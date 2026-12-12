const dataset="yusp48/geometry-dash-levels";
const offsets=[19683,20000,25000,30000,50000,75000,100000,125000,150000,166000,166546,166547,200000,300000];
for (const offset of offsets) {
  const url=new URL("https://datasets-server.huggingface.co/rows");
  url.searchParams.set("dataset",dataset);
  url.searchParams.set("config","default");
  url.searchParams.set("split","train");
  url.searchParams.set("offset",String(offset));
  url.searchParams.set("length","1");
  try {
    const response=await fetch(url,{headers:{accept:"application/json"},signal:AbortSignal.timeout(60000)});
    const body=await response.text();
    if(!response.ok){console.log("OFFSET",offset,"HTTP",response.status,body.slice(0,200));continue;}
    const data=JSON.parse(body),item=data.rows?.[0],row=item?.row||{};
    console.log("OFFSET",offset,JSON.stringify({
      requested:offset,
      returned:item?.row_idx,
      id:String(row.level_id||""),
      name:row.level_name||"",
      encodedLength:typeof row.level_string==="string"?row.level_string.length:0,
      truncated:item?.truncated_cells||[],
      total:data.num_rows_total,
      partial:data.partial
    }));
  } catch(error) {
    console.log("OFFSET",offset,"ERROR",String(error).slice(0,200));
  }
  await new Promise(resolve=>setTimeout(resolve,1500));
}
