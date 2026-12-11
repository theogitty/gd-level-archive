const HTML = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<meta name=\"color-scheme\" content=\"dark\">\n<title>GD Level Archive</title>\n<style>\n:root{color-scheme:dark;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif;background:#0b0b0e;color:#f2f2f5}\n*{box-sizing:border-box}\nbody{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}\nmain{width:min(100%,560px)}\nheader{display:flex;justify-content:flex-end;margin-bottom:28px}\na{color:#a7a7b5;font-size:13px;text-decoration:none}\na:hover{color:#fff;text-decoration:underline}\ntextarea{display:block;width:100%;min-height:140px;resize:vertical;border:1px solid #303039;border-radius:12px;background:#141419;color:#f4f4f6;padding:16px;font:inherit;font-size:15px;line-height:1.55;outline:none}\ntextarea:focus{border-color:#77778a;box-shadow:0 0 0 3px #ffffff12}\ntextarea::placeholder{color:#777783}\n.submit{display:flex;justify-content:flex-end;margin-top:12px}\nbutton{border:1px solid #3b3b46;border-radius:9px;background:#eeeef2;color:#111116;padding:10px 16px;font:inherit;font-size:13px;font-weight:650;cursor:pointer}\nbutton:hover{background:#fff}\nbutton:disabled{opacity:.55;cursor:wait}\n#status{min-height:22px;margin-top:13px;color:#a7a7b5;font-size:13px;line-height:1.5;overflow-wrap:anywhere}\n.note{margin-top:24px;color:#777783;font-size:12px;line-height:1.55}\n@media(max-width:480px){body{padding:18px}textarea{min-height:120px}}\n</style>\n</head>\n<body>\n<main>\n<header><a href=\"%%PROFILE_URL%%\" target=\"_blank\" rel=\"noopener noreferrer\">Internet Archive profile</a></header>\n<form id=\"form\">\n<textarea id=\"links\" name=\"links\" maxlength=\"30000\" required placeholder=\"Paste level links, creator profile links, or level IDs — one per line\"></textarea>\n<div class=\"submit\"><button id=\"submit\" type=\"submit\">Add levels</button></div>\n<p id=\"status\" role=\"status\" aria-live=\"polite\"></p>\n</form>\n<p class=\"note\">Creator profiles are read page by page. If GDBrowser fails after returning some pages, the levels already found are still queued and the import reports that it was partial. Existing level IDs are skipped. Up to 15 highest-liked levels are uploaded in each hourly haul; this is not an import limit. In-game level-list links are not supported yet.</p>\n</main>\n<script>\nconst form=document.getElementById(\"form\");\nconst field=document.getElementById(\"links\");\nconst status=document.getElementById(\"status\");\nconst button=document.getElementById(\"submit\");\nconst API=\"https://gdbrowser.com/api\";\nconst encoder=new TextEncoder();\n\nasync function gdJson(path){\n  const target=API+path;\n  let lastError=null;\n  for(let attempt=0;attempt<3;attempt++){\n    const controller=new AbortController();\n    const timer=setTimeout(()=>controller.abort(),20000);\n    try{\n      const response=await fetch(target,{\n        method:\"GET\",mode:\"cors\",credentials:\"omit\",cache:\"no-store\",\n        redirect:\"follow\",signal:controller.signal\n      });\n      const body=await response.text();\n      if(!response.ok){\n        lastError=new Error(\"GDBrowser API returned HTTP \"+response.status+(body?\": \"+body.slice(0,120):\"\"));\n        if(response.status===400||response.status===404||response.status===406)break;\n      }else{\n        let data;\n        try{data=JSON.parse(body)}catch{throw new Error(\"GDBrowser returned invalid JSON for \"+path)}\n        if(!data||data.error||data===\"-1\"||data===-1)throw new Error(\"GDBrowser did not return data for \"+path);\n        return data;\n      }\n    }catch(error){\n      lastError=error&&error.name===\"AbortError\"\n        ?new Error(\"GDBrowser timed out while reading \"+path)\n        :(error instanceof TypeError\n          ?new Error(\"Your browser could not read GDBrowser's API. This may be a CORS or network restriction.\")\n          :error);\n    }finally{\n      clearTimeout(timer);\n    }\n    if(attempt<2)await new Promise(resolve=>setTimeout(resolve,400*(attempt+1)));\n  }\n  throw lastError||new Error(\"GDBrowser API is unavailable.\");\n}\n\n\nfunction parseInput(value){\n  const v=value.trim();\n  if(/^[0-9]{1,12}$/.test(v))return {kind:\"level\",id:v};\n  let u;\n  try{u=new URL(v)}catch{throw new Error(\"Invalid link: \"+v)}\n  if(u.protocol!==\"https:\"&&u.protocol!==\"http:\")throw new Error(\"Invalid link: \"+v);\n  const host=u.hostname.toLowerCase();\n  const path=u.pathname.split(\"/\").filter(Boolean).map(part=>decodeURIComponent(part).trim());\n  const queryId=u.searchParams.get(\"levelID\")||u.searchParams.get(\"levelId\")||u.searchParams.get(\"level\");\n  if(queryId&&/^[0-9]{1,12}$/.test(queryId))return {kind:\"level\",id:queryId};\n  const account=u.searchParams.get(\"targetAccountID\")||u.searchParams.get(\"accountID\");\n  if(account&&/^[0-9]{1,12}$/.test(account))return {kind:\"profileAccount\",id:account};\n  if(host===\"gdbrowser.com\"||host===\"www.gdbrowser.com\"){\n    if(path.length===1&&/^[0-9]{1,12}$/.test(path[0]))return {kind:\"level\",id:path[0]};\n    const first=(path[0]||\"\").toLowerCase();\n    if([\"u\",\"user\",\"profile\"].includes(first)&&path[1])return {kind:\"profile\",name:path[1]};\n    if([\"list\",\"lists\",\"level-list\"].includes(first)&&path[1])return {kind:\"list\",id:path[1]};\n    if(first===\"profile\"&&u.searchParams.get(\"user\"))return {kind:\"profile\",name:u.searchParams.get(\"user\")};\n  }\n  const last=path[path.length-1]||\"\";\n  if(host.includes(\"geometrydash\")&&/^[0-9]{1,12}$/.test(last))return {kind:\"level\",id:last};\n  throw new Error(\"I could not identify a level or creator profile in: \"+v);\n}\n\nfunction asArray(data){\n  if(Array.isArray(data))return data;\n  if(data&&Array.isArray(data.levels))return data.levels;\n  if(data&&Array.isArray(data.data))return data.data;\n  if(data&&Array.isArray(data.results))return data.results;\n  return [];\n}\nfunction normalizeSearchLevels(data){\n  return asArray(data).map(item=>{\n    if(!item)return null;\n    const id=String(item.id!==undefined?item.id:(item.levelID!==undefined?item.levelID:\"\"));\n    if(!/^[0-9]{1,12}$/.test(id))return null;\n    const rawLikes=Number(item.likes||0);\n    if(!Number.isFinite(rawLikes))return null;\n    return {\n      id:id,\n      name:String(item.name||item.title||\"\"),\n      likes:item.disliked?-Math.abs(rawLikes):rawLikes,\n      disliked:!!item.disliked,\n      author:String(item.author||item.creator||\"\"),\n      difficulty:String(item.difficultyFace||item.difficulty||\"\"),\n      uploadDate:String(item.uploadDate||item.uploaded||item.date||item.createdAt||\"\"),\n      playerID:String(item.playerID||item.playerId||\"\"),\n      accountID:String(item.accountID||item.accountId||\"\")\n    };\n  }).filter(Boolean);\n}\nasync function resolveProfile(item){\n  const identifier=String(item.kind===\"profileAccount\"?item.id:item.name||\"\").trim();\n  const profile=await gdJson(\"/profile/\"+encodeURIComponent(identifier));\n  const playerID=String(profile.playerID||profile.playerId||profile.id||\"\");\n  if(!/^[0-9]{1,12}$/.test(playerID))throw new Error(\"GDBrowser did not return a player ID for profile \"+identifier);\n  const profileName=String(profile.username||profile.name||profile.author||identifier).trim();\n  const accountID=String(profile.accountID||profile.accountId||\"\");\n  const all=new Map();\n  let pagesFetched=0;\n  let warning=\"\";\n  for(let page=0;page<1000&&all.size<10000;page++){\n    status.textContent=\"Reading profile levels: page \"+(page+1)+\"; found \"+all.size+\"…\";\n    let response;\n    try{\n      // GDBrowser returns up to 10 level entries per search page.\n      // Continue by page until the API returns no new IDs. If a later\n      // request fails, return the levels already read instead of discarding them.\n      response=await gdJson(\"/search/\"+encodeURIComponent(playerID)+\"?user=1&count=10&page=\"+page);\n    }catch(error){\n      if(all.size===0)throw error;\n      warning=\"GDBrowser failed while reading page \"+(page+1)+\": \"+(error&&error.message?error.message:String(error));\n      break;\n    }\n    const levels=normalizeSearchLevels(response);\n    if(levels.length===0)break;\n    let added=0;\n    for(const level of levels){\n      if(all.has(level.id))continue;\n      all.set(level.id,{\n        ...level,\n        author:level.author||profileName,\n        playerID:level.playerID||playerID,\n        accountID:level.accountID||accountID,\n        profileImport:true\n      });\n      added++;\n      if(all.size>=10000)break;\n    }\n    pagesFetched++;\n    if(added===0){\n      warning=\"GDBrowser repeated a page without new level IDs at page \"+(page+1)+\".\";\n      break;\n    }\n    if(all.size>=10000){\n      warning=\"Reached the 10,000-level import safety ceiling. Re-submit later to collect any remaining levels.\";\n      break;\n    }\n    if(page<999)await new Promise(resolve=>setTimeout(resolve,250));\n  }\n  if(all.size===0)throw new Error(\"No uploaded levels were returned for profile \"+identifier);\n  return {levels:Array.from(all.values()),pagesFetched:pagesFetched,warning:warning};\n}\nasync function mapPool(items,limit,worker){\n  const output=new Array(items.length);\n  let next=0;\n  async function run(){\n    while(true){\n      const index=next++;\n      if(index>=items.length)return;\n      output[index]=await worker(items[index],index);\n    }\n  }\n  const runners=[];\n  for(let i=0;i<Math.min(limit,items.length);i++)runners.push(run());\n  await Promise.all(runners);\n  return output;\n}\nasync function downloadOne(meta){\n  if(meta.profileImport){\n    const rawLikes=Number(meta.likes||0);\n    if(!Number.isFinite(rawLikes))throw new Error(\"GDBrowser returned an invalid like count for level \"+meta.id);\n    return {\n      id:String(meta.id),\n      name:String(meta.name||meta.title||\"\"),\n      likes:Math.trunc(meta.disliked?-Math.abs(rawLikes):rawLikes),\n      disliked:!!meta.disliked,\n      description:String(meta.description||\"\"),\n      author:String(meta.author||\"\"),\n      playerID:String(meta.playerID||\"\"),\n      accountID:String(meta.accountID||\"\"),\n      difficulty:String(meta.difficulty||\"\"),\n      uploadDate:String(meta.uploadDate||\"\"),\n      length:String(meta.length||\"\"),\n      stars:Number(meta.stars||0),\n      gameVersion:String(meta.gameVersion||\"\")\n    };\n  }\n  const full=await gdJson(\"/level/\"+encodeURIComponent(meta.id));\n  const id=String(full.id||meta.id);\n  if(id!==meta.id)throw new Error(\"GDBrowser returned mismatched metadata for level \"+meta.id);\n  const rawLikes=Number(full.likes!==undefined?full.likes:(meta.likes||0));\n  const likes=full.disliked?-Math.abs(rawLikes):rawLikes;\n  if(!Number.isFinite(likes))throw new Error(\"GDBrowser returned an invalid like count for level \"+id);\n  return {\n    id:id,name:String(full.name||full.title||meta.name||\"\"),\n    likes:Math.trunc(likes),disliked:!!full.disliked,\n    description:String(full.description||\"\"),author:String(full.author||full.creator||\"\"),\n    playerID:String(full.playerID||\"\"),accountID:String(full.accountID||\"\"),\n    difficulty:String(full.difficultyFace||full.difficulty||\"\"),uploadDate:String(full.uploadDate||full.uploaded||full.date||full.createdAt||\"\"),length:String(full.length||\"\"),\n    stars:Number(full.stars||0),gameVersion:String(full.gameVersion||\"\")\n  };\n}\n\nasync function checkKnown(levelIds){\n  const known=new Set();\n  let queueRemaining=10000;\n  for(let offset=0;offset<levelIds.length;offset+=1000){\n    const response=await fetch(\"/api/levels/check\",{\n      method:\"POST\",\n      headers:{\"content-type\":\"application/json\"},\n      body:JSON.stringify({ids:levelIds.slice(offset,offset+1000)})\n    });\n    let data={};\n    try{data=await response.json()}catch{}\n    if(!response.ok)throw new Error(data.error||(\"Duplicate check returned HTTP \"+response.status));\n    for(const id of data.known||[])known.add(String(id));\n    if(Number.isFinite(Number(data.queueRemaining)))queueRemaining=Number(data.queueRemaining);\n  }\n  return {known,queueRemaining};\n}\nfunction makeBatches(levels){\n  const batches=[];\n  let current=[];\n  for(const level of levels){\n    const candidate=current.concat([level]);\n    const size=encoder.encode(JSON.stringify({levels:candidate})).length;\n    if(current.length&&(candidate.length>100||size>4300000)){\n      batches.push(current);\n      current=[level];\n    }else current=candidate;\n    if(encoder.encode(JSON.stringify({levels:current})).length>4800000)throw new Error(\"One level is too large to submit safely.\");\n  }\n  if(current.length)batches.push(current);\n  return batches;\n}\nasync function sendBatch(levels,index,total){\n  const response=await fetch(\"/api/levels\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({levels:levels})});\n  let data={};\n  try{data=await response.json()}catch{}\n  if(!response.ok)throw new Error(data.error||(\"Archive queue returned HTTP \"+response.status));\n  return data;\n}\nform.addEventListener(\"submit\",async function(event){\n  event.preventDefault();\n  const lines=field.value.split(/\\r?\\n/).map(x=>x.trim()).filter(Boolean);\n  if(!lines.length)return;\n  button.disabled=true;\n  const importWarnings=[];\n  try{\n    status.textContent=\"Reading the submitted links…\";\n    const parsed=lines.map(parseInput);\n    if(parsed.some(item=>item.kind===\"list\"))throw new Error(\"In-game level-list imports are not available through GDBrowser's documented API yet. Paste the level links from that list instead.\");\n    const metaById=new Map();\n    for(const item of parsed){\n      if(item.kind===\"level\"){\n        metaById.set(item.id,{id:item.id});\n      }else{\n        status.textContent=\"Loading creator profile \"+(item.name||item.id)+\"…\";\n        try{\n          const result=await resolveProfile(item);\n          for(const level of result.levels)metaById.set(level.id,level);\n          if(result.warning)importWarnings.push(\"Profile \"+(item.name||item.id)+\": \"+result.warning+\" Imported \"+result.levels.length+\" level(s) from \"+result.pagesFetched+\" page(s).\");\n        }catch(error){\n          importWarnings.push(\"Profile \"+(item.name||item.id)+\": \"+(error&&error.message?error.message:String(error)));\n        }\n      }\n    }\n    const metas=Array.from(metaById.values());\n    if(!metas.length)throw new Error(importWarnings.join(\" | \")||\"No levels were found in those links.\");\n\n    status.textContent=\"Checking which levels are already in the archive…\";\n    const check=await checkKnown(metas.map(level=>String(level.id)));\n    const alreadyKnown=metas.filter(level=>check.known.has(String(level.id))).length;\n    const newCandidates=metas.filter(level=>!check.known.has(String(level.id)));\n    const capacity=Math.max(0,Math.min(10000,check.queueRemaining));\n    const toImport=newCandidates.slice(0,capacity);\n    const deferredByCapacity=newCandidates.length-toImport.length;\n\n    if(!toImport.length){\n      const message=alreadyKnown\n        ?\"No new levels found. \"+alreadyKnown+\" level(s) are already queued or archived.\"\n        :\"The archive queue is full. Re-add this profile after some queued levels have been processed.\";\n      status.textContent=message+(importWarnings.length?\" Partial-import details: \"+importWarnings.join(\" | \"):\"\");\n      field.value=\"\";\n      return;\n    }\n\n    let completed=0,preparationFailures=0;\n    status.textContent=\"Preparing \"+toImport.length+\" new level(s)…\";\n    const preparedResults=await mapPool(toImport,4,async function(meta){\n      try{\n        const level=await downloadOne(meta);\n        completed++;\n        if(completed%25===0||completed+preparationFailures===toImport.length)status.textContent=\"Preparing new levels: \"+(completed+preparationFailures)+\" / \"+toImport.length;\n        return level;\n      }catch(error){\n        preparationFailures++;\n        importWarnings.push(\"Level \"+meta.id+\": \"+(error&&error.message?error.message:String(error)));\n        if(completed+preparationFailures===toImport.length)status.textContent=\"Preparing new levels: \"+(completed+preparationFailures)+\" / \"+toImport.length;\n        return null;\n      }\n    });\n    const prepared=preparedResults.filter(Boolean);\n    if(!prepared.length)throw new Error(importWarnings.join(\" | \")||\"GDBrowser did not provide metadata for any new levels.\");\n\n    const batches=makeBatches(prepared);\n    let saved=0,serverDuplicates=0,deferredByRace=0;\n    for(let i=0;i<batches.length;i++){\n      status.textContent=\"Adding new levels to the queue: batch \"+(i+1)+\" / \"+batches.length;\n      const result=await sendBatch(batches[i],i,batches.length);\n      saved+=Number(result.saved||0);\n      serverDuplicates+=Number(result.duplicates||0);\n      deferredByRace+=Number(result.deferred||0);\n    }\n    const skipped=alreadyKnown+serverDuplicates;\n    const deferred=deferredByCapacity+deferredByRace;\n    let message=\"Queued \"+saved+\" new level(s). Skipped \"+skipped+\" already known; \"+deferred+\" deferred because the queue is full. Up to 15 highest-liked levels are uploaded in each hourly haul; 15 is not an import limit.\";\n    if(importWarnings.length)message+=\" Partial-import details: \"+importWarnings.join(\" | \")+\" Re-submit the profile later; IDs already queued will be skipped.\";\n    status.textContent=message;\n    field.value=\"\";\n  }catch(error){\n    status.textContent=(error&&error.message?error.message:\"Import failed.\")+\" No new data was confirmed for any unsaved batch.\";\n  }finally{button.disabled=false;}\n});\n</script>\n</body>\n</html>"

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, function (char) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
  });
}

function profileUrl(env) {
  const fallback = "https://archive.org/account/";
  try {
    const url = new URL(env.IA_PROFILE_URL || fallback);
    return url.protocol === "https:" ? url.href : fallback;
  } catch {
    return fallback;
  }
}

function parseSubmissionInput(input) {
  const value = String(input || "").trim();
  if (/^[0-9]{1,12}$/.test(value)) return { kind: "level", id: value };

  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  const host = url.hostname.toLowerCase();
  const allowed = [
    "gdbrowser.com", "www.gdbrowser.com",
    "gdbrowser.5v.pl", "www.gdbrowser.5v.pl",
    "geometrydash.com", "www.geometrydash.com",
    "boomlings.com", "www.boomlings.com",
    "robtopgames.org", "www.robtopgames.org",
    "gdladder.com", "www.gdladder.com"
  ];
  if (!allowed.includes(host)) return null;

  const parts = url.pathname.split("/").filter(Boolean).map(function (part) {
    try { return decodeURIComponent(part); } catch { return part; }
  });
  const listId = url.searchParams.get("listID") || url.searchParams.get("listId");
  if (listId && /^[0-9]{1,12}$/.test(listId)) return { kind: "list", id: listId };

  const accountId = url.searchParams.get("targetAccountID") || url.searchParams.get("accountID");
  if (accountId && /^[0-9]{1,12}$/.test(accountId)) return { kind: "profileAccount", id: accountId };

  const first = (parts[0] || "").toLowerCase();
  if (["list", "lists", "level-list", "level-list"].includes(first) && parts[1] && /^[0-9]{1,12}$/.test(parts[1])) {
    return { kind: "list", id: parts[1] };
  }
  if (["u", "user", "profile"].includes(first) && parts[1] && parts[1].length <= 50) {
    return { kind: "profile", name: parts[1] };
  }
  if (first === "level" && parts[1] && /^[0-9]{1,12}$/.test(parts[1])) {
    return { kind: "level", id: parts[1] };
  }
  if (parts.length === 1 && /^[0-9]{1,12}$/.test(parts[0])) {
    return { kind: "level", id: parts[0] };
  }
  return null;
}

async function gdPost(endpoint, fields) {
  const body = new URLSearchParams();
  body.set("secret", "Wmfd2893gb7");
  const minimal = !!(fields && fields.__minimal);
  if (!minimal) { body.set("gameVersion", "22"); body.set("binaryVersion", "51"); }
  for (const [key, value] of Object.entries(fields || {})) {
    if (key !== "__minimal" && value !== undefined && value !== null) body.set(key, String(value));
  }
  const response = await fetch("https://www.boomlings.com/database/" + endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "" },
    body: body.toString(),
    signal: AbortSignal.timeout(20000)
  });
  const text = await response.text();
  if (!response.ok) {
    const detail = text.replace(/\s+/g, " ").trim().slice(0, 220);
    const ray = response.headers.get("cf-ray");
    const mitigated = response.headers.get("cf-mitigated");
    throw new Error("Geometry Dash returned HTTP " + response.status + " for " + endpoint +
      (ray ? " (CF-Ray " + ray + ")" : "") +
      (mitigated ? " (cf-mitigated: " + mitigated + ")" : "") +
      (detail ? ": " + detail : "."));
  }
  if (!text || text.trim() === "-1") throw new Error("Geometry Dash could not find the requested profile, list, or levels.");
  return text;
}

async function gdbrowserJson(path) {
  const target = "https://gdbrowser.com/api" + path;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // Use fetch's default Accept header. GDBrowser's own examples do not
      // request application/json explicitly; that header triggered HTTP 406.
      const response = await fetch(target, { redirect: "follow" });
      const text = await response.text();
      if (!response.ok) {
        const detail = text.trim().slice(0, 180);
        lastError = new Error(
          "GDBrowser returned HTTP " + response.status +
          (detail ? ": " + detail : "") +
          "."
        );
        if (response.status === 406 || response.status === 400 || response.status === 404) break;
      } else {
        if (!text || text.trim() === "-1") {
          throw new Error("GDBrowser could not find the requested Geometry Dash data (it returned -1).");
        }
        try { return JSON.parse(text); }
        catch { throw new Error("GDBrowser returned an invalid response."); }
      }
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (/HTTP 406|HTTP 400|HTTP 404/.test(lastError.message)) break;
    }
    if (attempt < 2) await new Promise(function (resolve) { setTimeout(resolve, 350 * (attempt + 1)); });
  }
  throw lastError || new Error("GDBrowser API is unavailable.");
}

function normalizeGDBrowserLevels(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data && data.levels) ? data.levels : [];
  return list.filter(function (level) {
    return level && (level.id !== undefined || level.levelID !== undefined);
  }).map(function (level) {
    const id = String(level.id !== undefined ? level.id : level.levelID);
    return {
      id: id,
      title: String(level.name || level.title || ""),
      likes: level.disliked ? -Math.abs(Number(level.likes || 0)) : Number(level.likes || 0)
    };
  }).filter(function (level) {
    return /^[0-9]{1,12}$/.test(level.id) && Number.isFinite(level.likes);
  });
}

async function resolveProfileUserId(item) {
  const identifier = item.kind === "profileAccount" ? item.id : item.name;
  const profile = await gdbrowserJson("/profile/" + encodeURIComponent(identifier));
  const playerId = profile && (profile.playerID || profile.playerId || profile.id);
  if (!playerId) throw new Error("GDBrowser could not resolve the Geometry Dash profile: " + identifier);
  return String(playerId);
}

async function fetchGDBrowserProfileLevels(playerId, label) {
  const all = new Map();
  let pages = 1;
  for (let page = 0; page < pages && page < 500; page++) {
    const data = await gdbrowserJson("/search/" + encodeURIComponent(playerId) + "?user=1&count=500&page=" + page);
    const levels = normalizeGDBrowserLevels(data);
    for (const level of levels) all.set(level.id, level);

    const first = Array.isArray(data) ? data[0] : data;
    const totalPages = Number(first && (first.pages || first.totalPages || first.pageCount) || 0);
    if (totalPages > 0) pages = Math.min(500, totalPages);
    else if (levels.length === 0 || levels.length < 10) break;
    else pages = page + 2;
  }
  if (all.size === 0) throw new Error("No uploaded levels were returned for " + label + ".");
  return Array.from(all.values());
}

async function fetchGDBrowserLevelList(listId) {
  // GDBrowser's public API documents custom ID lists, but not a route for
  // fetching Geometry Dash's in-game curated-list IDs.
  throw new Error("Geometry Dash's list endpoint is currently rejecting Cloudflare Worker requests. Individual levels and complete creator profiles can still be imported; in-game list imports will work once the upstream endpoint permits access.");
}

function parseLevelSearchPage(response) {
  const firstPart = String(response).split("#", 1)[0];
  const records = firstPart.split("|").filter(Boolean);
  const levels = [];
  for (const record of records) {
    const fields = parseLevelObject(record);
    if (fields["1"] && /^[0-9]{1,12}$/.test(fields["1"])) {
      levels.push({
        id: String(fields["1"]),
        title: fields["2"] || "",
        likes: Number(fields["14"] || 0)
      });
    }
  }
  const pieces = String(response).split("#");
  const pageInfo = (pieces[2] || "").split(":");
  return {
    levels: levels,
    total: Number(pageInfo[0] || 0),
    pageSize: Number(pageInfo[2] || 10)
  };
}

async function fetchAllLevelsByType(type, id, label) {
  const firstText = await gdPost("getGJLevels21.php", { type: type, str: id, page: 0 });
  const first = parseLevelSearchPage(firstText);
  if (first.levels.length === 0) throw new Error("No levels were found for " + label + ".");
  const pageSize = Math.max(1, Math.min(100, first.pageSize || 10));
  const pageCount = Math.max(1, Math.ceil((first.total || first.levels.length) / pageSize));
  if (pageCount > 500) {
    throw new Error(label + " contains more than 5,000 levels. Please submit it in smaller parts.");
  }

  const all = first.levels.slice();
  for (let start = 1; start < pageCount; start += 6) {
    const end = Math.min(pageCount, start + 6);
    const pages = [];
    for (let page = start; page < end; page++) pages.push(page);
    const responses = await Promise.all(pages.map(function (page) {
      return gdPost("getGJLevels21.php", { type: type, str: id, page: page });
    }));
    for (const response of responses) {
      const parsed = parseLevelSearchPage(response);
      for (const level of parsed.levels) all.push(level);
    }
    if (end < pageCount) await new Promise(function (resolve) { setTimeout(resolve, 120); });
  }

  const unique = new Map();
  for (const level of all) unique.set(level.id, level);
  return Array.from(unique.values());
}

async function expandSubmission(item) {
  if (item.kind === "level") {
    const level = await gdbrowserJson("/level/" + encodeURIComponent(item.id));
    return [{id:String(level.id || item.id),title:String(level.name || ""),likes:level.disliked ? -Math.abs(Number(level.likes || 0)) : Number(level.likes || 0)}];
  }
  if (item.kind === "profile" || item.kind === "profileAccount") {
    const userId = await resolveProfileUserId(item);
    return await fetchGDBrowserProfileLevels(userId,"profile " + (item.name || item.id));
  }
  if (item.kind === "list") {
    return await fetchGDBrowserLevelList(item.id);
  }
  return [];
 }

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map(function (b) {
    return b.toString(16).padStart(2, "0");
  }).join("");
}

async function handleCheckKnown(request, env) {
  const rawBody=await request.text();
  if(rawBody.length>250000)return json({error:"Duplicate-check request is too large."},413);
  let payload;
  try{payload=JSON.parse(rawBody)}catch{return json({error:"Invalid duplicate-check request."},400)}
  if(!Array.isArray(payload.ids)||payload.ids.length===0||payload.ids.length>1000)return json({error:"Supply between 1 and 1,000 level IDs."},400);
  const ids=Array.from(new Set(payload.ids.map(value=>String(value))));
  if(ids.some(id=>!/^[0-9]{1,12}$/.test(id)))return json({error:"The duplicate check contains an invalid level ID."},400);
  const known=new Set();
  for(let offset=0;offset<ids.length;offset+=80){
    const part=ids.slice(offset,offset+80);
    const placeholders=part.map(()=>"?").join(",");
    const result=await env.DB.prepare("SELECT level_id FROM levels WHERE level_id IN ("+placeholders+")").bind(...part).all();
    for(const row of result.results||[])known.add(String(row.level_id));
  }
  const pending=await env.DB.prepare("SELECT COUNT(*) AS count FROM levels WHERE status='pending'").first();
  const queuePending=Number(pending&&pending.count||0);
  return json({checked:ids.length,known:Array.from(known),queuePending:queuePending,queueRemaining:Math.max(0,10000-queuePending)});
}

async function handleSubmit(request, env) {
  const rawBody=await request.text();
  if(rawBody.length>5000000)return json({error:"Submission is too large. Send a smaller batch."},413);
  let payload;try{payload=JSON.parse(rawBody)}catch{return json({error:"Invalid request body."},400)}
  if(!Array.isArray(payload.levels)||payload.levels.length===0)return json({error:"No level metadata was supplied. Reload and submit again."},400);
  if(payload.levels.length>100)return json({error:"A request can contain up to 100 levels."},400);
  const normalized=[],seen=new Set();
  for(const level of payload.levels){
    if(!level||typeof level!=="object")continue;
    const id=String(level.id||"");
    if(!/^[0-9]{1,12}$/.test(id)||seen.has(id))continue;
    seen.add(id);
    const rawLikes=Number(level.likes||0),likes=level.disliked?-Math.abs(rawLikes):rawLikes;
    if(!Number.isFinite(likes))return json({error:"Invalid like count for level "+id+"."},400);
    const metadata={
      name:String(level.name||level.title||"").slice(0,500),author:String(level.author||"").slice(0,200),
      description:String(level.description||"").slice(0,4000),playerID:String(level.playerID||"").slice(0,32),
      accountID:String(level.accountID||"").slice(0,32),difficulty:String(level.difficulty||"").slice(0,40),
      length:String(level.length||"").slice(0,20),stars:Number.isFinite(Number(level.stars))?Number(level.stars):0,
      gameVersion:String(level.gameVersion||"").slice(0,20),uploadDate:String(level.uploadDate||"").slice(0,100)
    };
    normalized.push({id,title:metadata.name,likes:Math.trunc(likes),metadataJson:JSON.stringify(metadata),sourceUrl:"https://gdbrowser.com/"+id});
  }
  if(normalized.length===0)return json({error:"No valid Geometry Dash level metadata was supplied."},400);
  const ip=request.headers.get("CF-Connecting-IP")||"unknown",ipHash=await sha256Hex(ip),now=Date.now();
  const rate=await env.DB.prepare("SELECT window_start, request_count FROM rate_limits WHERE ip_hash = ?").bind(ipHash).first();
  if(rate&&now-Number(rate.window_start)<60000&&Number(rate.request_count)>=120)return json({error:"Too many import batches from this connection. Wait a minute and try again."},429);
  if(!rate||now-Number(rate.window_start)>=60000){
    await env.DB.prepare("INSERT INTO rate_limits (ip_hash, window_start, request_count) VALUES (?, ?, 1) ON CONFLICT(ip_hash) DO UPDATE SET window_start = excluded.window_start, request_count = 1").bind(ipHash,now).run();
  }else await env.DB.prepare("UPDATE rate_limits SET request_count = request_count + 1 WHERE ip_hash = ?").bind(ipHash).run();

  const existing=new Set();
  for(let offset=0;offset<normalized.length;offset+=80){
    const part=normalized.slice(offset,offset+80).map(level=>level.id);
    const placeholders=part.map(()=>"?").join(",");
    const result=await env.DB.prepare("SELECT level_id FROM levels WHERE level_id IN ("+placeholders+")").bind(...part).all();
    for(const row of result.results||[])existing.add(String(row.level_id));
  }
  const fresh=normalized.filter(level=>!existing.has(level.id));
  if(fresh.length===0)return json({saved:0,duplicates:normalized.length,deferred:0,message:"All supplied levels are already queued or archived; nothing was changed."});

  const count=await env.DB.prepare("SELECT COUNT(*) AS count FROM levels WHERE status='pending'").first();
  const pendingCount=Number(count&&count.count||0);
  const available=Math.max(0,10000-pendingCount);
  const toInsert=fresh.slice(0,available);
  const deferred=fresh.length-toInsert.length;
  let saved=0;
  for(let offset=0;offset<toInsert.length;offset+=100){
    const batch=toInsert.slice(offset,offset+100);
    const statements=batch.map(level=>env.DB.prepare(
      "INSERT OR IGNORE INTO levels (level_id, source_url, status, submitted_at, title, likes, level_data, metadata_json) VALUES (?, ?, 'pending', ?, ?, ?, NULL, ?)"
    ).bind(level.id,level.sourceUrl,now,level.title||null,level.likes,level.metadataJson));
    const results=await env.DB.batch(statements);
    for(const result of results||[])saved+=Number(result&&result.meta&&result.meta.changes||0);
  }
  const duplicates=normalized.length-fresh.length+(toInsert.length-saved);
  return json({
    saved:saved,duplicates:duplicates,deferred:deferred,
    message:"Added "+saved+" new level(s); skipped "+duplicates+" already known; deferred "+deferred+" because the queue is full."
  });
}


function parseLevelObject(levelRecord) {
  const parts = String(levelRecord || "").split(":");
  const values = {};
  for (let i = 0; i + 1 < parts.length; i += 2) {
    values[parts[i]] = parts[i + 1];
  }
  return values;
}

async function fetchLikesBatch(ids) {
  const results = [];
  for (let offset = 0; offset < ids.length; offset += 8) {
    const batch = ids.slice(offset, offset + 8);
    const resolved = await Promise.all(batch.map(async function (id) {
      const level = await gdbrowserJson("/level/" + encodeURIComponent(id));
      return {
        id: String(level.id || id),
        title: String(level.name || level.title || ""),
        likes: Number(level.likes || 0)
      };
    }));
    results.push(...resolved);
  }
  return results;
}

function xmlEscape(value) {
  return String(value === undefined || value === null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function base64Utf8(value) {
  const bytes = new TextEncoder().encode(String(value || ""));
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}
function parseServerLevelResponse(responseText, expectedId) {
  const levelPart = String(responseText || "").split("#", 1)[0];
  const parts = levelPart.split(":");
  const fields = {};
  for (let i = 0; i + 1 < parts.length; i += 2) fields[parts[i]] = parts[i + 1];
  if (String(fields["1"] || "") !== String(expectedId)) throw new Error("Geometry Dash returned a different level ID than requested.");
  if (!fields["4"] || !/^[A-Za-z0-9_\-+/=]+$/.test(fields["4"])) throw new Error("Geometry Dash returned metadata but no playable level string.");
  return fields;
}
function plistEntry(key, kind, value) {
  if (kind === "bool") return "<key>" + key + "</key>" + (value ? "<true/>" : "<false/>");
  if (kind === "integer") {
    const number = Number(value);
    return "<key>" + key + "</key><integer>" + (Number.isFinite(number) ? Math.trunc(number) : 0) + "</integer>";
  }
  return "<key>" + key + "</key><string>" + xmlEscape(value) + "</string>";
}
async function gzipBase64Url(value) {
  if (typeof CompressionStream === "undefined") throw new Error("This Worker runtime does not support GZIP compression required for .gdlvl exports.");
  const compressed = await new Response(
    new Blob([new TextEncoder().encode(value)]).stream().pipeThrough(new CompressionStream("gzip"))
  ).arrayBuffer();
  const bytes = new Uint8Array(compressed);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_");
}
async function downloadLevel(id, metadata) {
  const meta = metadata && typeof metadata === "object" ? metadata : {};
  let responseText = "";
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // Official documented download endpoint. Deliberately use the minimum
      // required fields and documented empty User-Agent; no impersonation.
      responseText = await gdPost("downloadGJLevel22.php", { levelID: String(id), __minimal: true });
      lastError = null;
      break;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (/HTTP 403|HTTP 400|HTTP 404|could not find/.test(lastError.message)) break;
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  if (lastError) throw lastError;

  const server = parseServerLevelResponse(responseText, id);
  const name = String(server["2"] || meta.name || "Untitled Geometry Dash level").slice(0, 500);
  const author = String(meta.author || "").slice(0, 200);
  const description = server["3"] || base64Utf8(meta.description || "");
  const creatorId = String(server["6"] || meta.playerID || "0");
  const length = Number(server["15"] || 0);
  const isDemon = Number(server["17"] || 0) === 1;
  const difficultyNumerator = Number(server["9"] || 0);
  const difficultyMap = {10:1,20:2,30:3,40:4,50:5};
  const difficultyText = String(meta.difficulty || "").toLowerCase();
  const textDifficulty = {auto:0,easy:1,normal:2,hard:3,harder:4,insane:5,demon:6,"easy demon":6,"medium demon":6,"hard demon":6,"insane demon":6,"extreme demon":6};
  const difficulty = isDemon ? 6 : (difficultyMap[difficultyNumerator] || textDifficulty[difficultyText] || 0);
  const difficultyLabels = {10:"Easy",20:"Normal",30:"Hard",40:"Harder",50:"Insane"};
  const difficultyName = String(meta.difficulty || meta.difficultyFace || (isDemon ? "Demon" : (Number(server["25"] || 0) === 1 ? "Auto" : (difficultyLabels[difficultyNumerator] || "Unrated")))).trim() || "Unrated";
  const creatorName = String(meta.author || meta.creator || "").trim() || "Unknown creator";
  const uploadDate = String(server["28"] || meta.uploadDate || meta.uploaded || meta.date || meta.createdAt || "").trim() || "Unknown date";

  const entries = [
    plistEntry("k1","integer",server["1"]),
    plistEntry("k2","string",name),
    plistEntry("k3","string",description),
    plistEntry("k4","string",server["4"]),
    plistEntry("k5","string",author),
    plistEntry("k6","integer",creatorId),
    plistEntry("k7","integer",difficulty),
    plistEntry("k8","integer",server["12"]),
    plistEntry("k11","integer",server["10"]),
    plistEntry("k13","bool",true),
    plistEntry("k14","bool",false),
    plistEntry("k15","bool",true),
    plistEntry("k16","integer",server["5"]),
    plistEntry("k17","integer",server["13"]),
    plistEntry("k21","integer",2),
    plistEntry("k22","integer",server["14"] !== undefined ? server["14"] : (meta.likes || 0)),
    plistEntry("k23","integer",length),
    plistEntry("k25","bool",isDemon),
    plistEntry("k26","integer",server["18"]),
    plistEntry("k27","integer",server["19"]),
    plistEntry("k33","bool",Number(server["25"] || 0) === 1),
    plistEntry("k42","integer",server["30"]),
    plistEntry("k43","bool",Number(server["31"] || 0) === 1),
    plistEntry("k45","integer",server["35"]),
    plistEntry("k48","integer",server["45"]),
    plistEntry("k50","integer",51),
    plistEntry("k60","integer",meta.accountID || 0),
    plistEntry("k64","integer",server["37"]),
    plistEntry("k65","bool",Number(server["38"] || 0) === 1),
    plistEntry("k66","integer",server["39"]),
    plistEntry("k72","bool",Number(server["40"] || 0) === 1),
    plistEntry("k75","integer",server["42"]),
    plistEntry("k76","integer",server["43"]),
    plistEntry("k80","integer",server["46"]),
    plistEntry("k81","integer",server["47"]),
    plistEntry("k104","string",server["52"]),
    plistEntry("k105","string",server["53"]),
    plistEntry("k95","integer",server["57"])
  ];
  const plist = '<?xml version="1.0" encoding="UTF-8"?>' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">' +
    '<plist version="1.0" gjver="2.0"><dict>' + entries.join("") + "</dict></plist>";
  const file = await gzipBase64Url(plist);
  return {
    raw:file,filename:name,byteLength:new TextEncoder().encode(file).length,
    creator:creatorName,difficulty:difficultyName,uploadDate:uploadDate,
    fields:{"1":String(id),"2":name,"14":String(server["14"] !== undefined ? server["14"] : (meta.likes || 0))}
  };
}

async function findExistingArchiveLevel(identifier, levelId) {
  const target="https://archive.org/metadata/"+encodeURIComponent(identifier);
  let lastError=null;
  for(let attempt=0;attempt<4;attempt++){
    try{
      const response=await fetch(target,{headers:{accept:"application/json"},signal:AbortSignal.timeout(20000)});
      if(response.status===404)return null;
      if(!response.ok){
        const detail=(await response.text()).replace(/\s+/g," ").trim().slice(0,180);
        lastError=new Error("Internet Archive duplicate check returned HTTP "+response.status+(detail?": "+detail:"."));
        if (/\bSlowDown\b|total_tasks_queued exceeds global_limit/i.test(detail)) {
      throw new Error("Internet Archive rate limit (SlowDown): " + detail);
    }
    const retryable=[408,425,429].includes(response.status)||response.status>=500;
        if(!retryable)throw lastError;
      }else{
        let data;
        try{data=await response.json();}
        catch(error){lastError=new Error("Internet Archive duplicate check returned invalid JSON: "+String(error).slice(0,120));}
        if(data){
          const files=Array.isArray(data&&data.files)?data.files:[];
          const suffix="-"+String(levelId)+".gdlvl";
          const match=files.find(file=>file&&typeof file.name==="string"&&(file.name.endsWith(suffix)||file.name===String(levelId)+".gdlvl"));
          return match?match.name:null;
        }
      }
    }catch(error){
      lastError=error instanceof Error?error:new Error(String(error));
      const match=lastError.message.match(/HTTP (\d{3})/);
      const status=match?Number(match[1]):0;
      const retryable=!status||[408,425,429].includes(status)||status>=500;
      if(!retryable)throw lastError;
    }
    if(attempt<3)await new Promise(resolve=>setTimeout(resolve,500*Math.pow(2,attempt)));
  }
  throw lastError||new Error("Internet Archive duplicate check failed after retries.");
}


async function checkArchiveS3Limit(env, identifier) {
  const access = String(env.IA_S3_ACCESS_KEY || "");
  if (!access) throw new Error("Internet Archive access key is not configured.");
  const url = new URL("https://s3.us.archive.org/");
  url.searchParams.set("check_limit", "1");
  url.searchParams.set("accesskey", access);
  url.searchParams.set("bucket", String(identifier || ""));
  const response = await fetch(url.toString(), {
    headers:{ accept:"application/json" },
    signal:AbortSignal.timeout(12000)
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error("Internet Archive check_limit returned HTTP " + response.status + (body ? ": " + body.replace(/\s+/g," ").slice(0,220) : ""));
  }
  let data;
  try { data = JSON.parse(body); }
  catch { throw new Error("Internet Archive check_limit returned invalid JSON."); }
  const value = Number(data && data.over_limit);
  if (!Number.isFinite(value)) throw new Error("Internet Archive check_limit response did not contain over_limit.");
  const sourceDetail = data.detail && typeof data.detail === "object" ? data.detail : {};
  const numericKeys = ["total_tasks_queued","total_global_limit","accesskey_tasks_queued","accesskey_global_limit","bucket_tasks_queued","bucket_global_limit"];
  const metrics = {};
  for (const key of numericKeys) {
    const value = data[key] !== undefined ? data[key] : sourceDetail[key];
    if (value !== undefined && value !== null) metrics[key] = value;
  }
  const detail = Object.keys(sourceDetail).length ? sourceDetail : (typeof data.detail === "string" ? data.detail : null);
  return { overLimit:value !== 0, metrics:metrics, detail:detail, responseFields:Object.keys(data) };
}

async function uploadToArchive(env, identifier, filename, content, title, description) {
  const access = String(env.IA_S3_ACCESS_KEY || "");
  const secret = String(env.IA_S3_SECRET_KEY || "");
  if (!access || !secret) throw new Error("Internet Archive credentials are not configured.");

  const headers = {
    "authorization": "LOW " + access + ":" + secret,
    "content-type": "application/octet-stream",
    "x-amz-auto-make-bucket": "1",
    "x-archive-auto-make-bucket": "1",
    "x-archive-queue-derive": "0",
    "x-archive-meta-mediatype": "data",
    "x-archive-meta-title": "uri(" + encodeURIComponent(title) + ")",
    "x-archive-meta-description": "uri(" + encodeURIComponent(description) + ")"
  };

  let target = "https://s3.us.archive.org/" + encodeURIComponent(identifier) + "/" + encodeURIComponent(filename);
  let redirects=0;
  let lastError=null;
  for(let attempt=0;attempt<4;attempt++){
    let response;
    try{
      response=await fetch(target,{method:"PUT",headers:headers,body:content,redirect:"manual",signal:AbortSignal.timeout(60000)});
    }catch(error){
      lastError=new Error("Internet Archive upload request failed: "+String(error).slice(0,220));
      if(attempt<3)await new Promise(resolve=>setTimeout(resolve,750*Math.pow(2,attempt)));
      continue;
    }
    if([301,302,307,308].includes(response.status)&&response.headers.get("location")){
      if(++redirects>4)throw new Error("Internet Archive redirected the upload too many times.");
      target=new URL(response.headers.get("location"),target).toString();
      attempt--;
      continue;
    }
    const responseText=(await response.text()).trim();
    const responseIsError=/<Error(?:\s|>)/i.test(responseText)||/<Code>[^<]+<\/Code>/i.test(responseText);
    if(response.ok&&!responseIsError)return;
    const detail=responseText.replace(/\s+/g," ").slice(0,350);
    lastError=new Error("Internet Archive upload failed with HTTP "+response.status+(responseIsError?" (error response body)": "")+(detail?": "+detail:""));
    const retryable=[408,425,429].includes(response.status)||response.status>=500;
    if(!retryable||attempt===3)throw lastError;
    await new Promise(resolve=>setTimeout(resolve,750*Math.pow(2,attempt)));
  }
  throw lastError||new Error("Internet Archive upload failed after retries.");
}

async function runHourly(env, scheduledTime) {
  if (!env.IA_S3_ACCESS_KEY || !env.IA_S3_SECRET_KEY) {
    console.log(JSON.stringify({ event:"hourly_skipped", reason:"Internet Archive credentials have not been configured." }));
    return;
  }

  const hourSlot = Math.floor(Number(scheduledTime || Date.now()) / 3600000);
  const lock = await env.DB.prepare(
    "INSERT OR IGNORE INTO hourly_runs (hour_slot, started_at, outcome) VALUES (?, ?, 'running')"
  ).bind(hourSlot, Date.now()).run();
  if (!lock.meta || lock.meta.changes === 0) return;

  try {
    const pendingCountRow=await env.DB.prepare("SELECT COUNT(*) AS count FROM levels WHERE status='pending'").first();
    const pendingCount=Number(pendingCountRow&&pendingCountRow.count||0);
    const retryCooldownHours=Math.max(6,Math.ceil(pendingCount/15)+2);
    const retryCutoff=Date.now()-retryCooldownHours*60*60*1000;
    const queue = await env.DB.prepare(
      "SELECT level_id, source_url, submitted_at, title, likes, metadata_json FROM levels WHERE status = 'pending' AND (last_checked_at IS NULL OR last_checked_at <= ?) ORDER BY COALESCE(likes, 0) DESC, submitted_at ASC LIMIT 15"
    ).bind(retryCutoff).all();
    const pending = queue.results || [];
    if (pending.length === 0) {
      await env.DB.prepare("UPDATE hourly_runs SET finished_at = ?, outcome = 'empty' WHERE hour_slot = ?").bind(Date.now(), hourSlot).run();
      return;
    }

    const ranked = pending.map(function (row) {
      return {
        id: String(row.level_id),
        sourceUrl: row.source_url,
        title: row.title || "",
        likes: Number(row.likes || 0),
        submittedAt: Number(row.submitted_at),
        metadataJson: row.metadata_json
      };
    });
    ranked.sort(function (a, b) {
      return (b.likes - a.likes) || (a.submittedAt - b.submittedAt);
    });

    const selected = ranked.slice(0, 15);
    // Check Archive.org's documented IAS3 check_limit endpoint before any PUTs.
    // If the global or per-item queue is over limit, defer the whole haul.
    try {
      const readiness = await checkArchiveS3Limit(env, "gd-level-archive-" + selected[0].id);
      const rationingEngaged = Number(readiness.detail && readiness.detail.rationing_engaged || 0) > 0;
      const globalQueued = Number(readiness.metrics && readiness.metrics.total_tasks_queued || 0);
      const globalLimit = Number(readiness.metrics && readiness.metrics.total_global_limit || 0);
      const globalHeadroom = globalLimit > 0 ? globalLimit - globalQueued : null;
      const minimumHeadroom = Math.max(50, selected.length * 3);
      if (readiness.overLimit || rationingEngaged || (globalHeadroom !== null && globalHeadroom < minimumHeadroom)) {
        const reason = readiness.overLimit ? "archive-org-overloaded" :
          rationingEngaged ? "archive-org-rationing" : "archive-org-low-global-headroom";
        const outcome = "paused:" + reason;
        await env.DB.prepare("UPDATE hourly_runs SET finished_at = ?, outcome = ? WHERE hour_slot = ?")
          .bind(Date.now(), outcome, hourSlot).run();
        console.log(JSON.stringify({
          event:"archive_uploads_paused",reason:reason,
          globalHeadroom:globalHeadroom,minimumHeadroom:minimumHeadroom,
          detail:readiness.detail
        }));
        return;
      }
    } catch (limitError) {
      const detail=limitError instanceof Error?limitError.message:String(limitError);
      const outcome="paused:archive-org-limit-check-unavailable";
      await env.DB.prepare("UPDATE hourly_runs SET finished_at = ?, outcome = ? WHERE hour_slot = ?")
        .bind(Date.now(), outcome + ":" + detail.slice(0,500), hourSlot).run();
      console.error(JSON.stringify({event:"archive_limit_check_failed",error:detail}));
      return;
    }

    let uploaded = 0;
    let failed = 0;
    let skipped = 0;
    let archivePaused = false;
    let geometryDashPaused = false;
    for (const chosen of selected) {
      try {
        const current = await env.DB.prepare(
          "SELECT status, archive_identifier FROM levels WHERE level_id = ?"
        ).bind(chosen.id).first();
        if (!current || current.status !== "pending") {
          skipped++;
          console.log(JSON.stringify({ event:"duplicate_queue_entry_skipped", levelId:chosen.id, status:current&&current.status||"missing" }));
          continue;
        }
        const identifier = "gd-level-archive-" + chosen.id;
        if (current.archive_identifier) {
          const existingUrl = "https://archive.org/details/" + current.archive_identifier;
          await env.DB.prepare(
            "UPDATE levels SET status='uploaded', archive_url=COALESCE(archive_url, ?), archived_at=COALESCE(archived_at, ?), last_checked_at=?, last_error=NULL WHERE level_id=? AND status='pending'"
          ).bind(existingUrl,Date.now(),Date.now(),chosen.id).run();
          skipped++;
          console.log(JSON.stringify({ event:"duplicate_database_archive_skipped", levelId:chosen.id, archiveIdentifier:current.archive_identifier }));
          continue;
        }
        const priorFile = await findExistingArchiveLevel(identifier, chosen.id);
        if (priorFile) {
          const archiveUrl = "https://archive.org/details/" + identifier;
          await env.DB.prepare(
            "UPDATE levels SET status='uploaded', archive_identifier=?, archive_url=?, archived_at=COALESCE(archived_at, ?), last_checked_at=?, last_error=NULL WHERE level_id=? AND status='pending'"
          ).bind(identifier,archiveUrl,Date.now(),Date.now(),chosen.id).run();
          skipped++;
          console.log(JSON.stringify({ event:"duplicate_archive_file_prevented", levelId:chosen.id, filename:priorFile, archiveUrl:archiveUrl }));
          continue;
        }

        let metadata = {};
        try { metadata = chosen.metadataJson ? JSON.parse(chosen.metadataJson) : {}; } catch {}
        const downloaded = await downloadLevel(chosen.id, metadata);
        const title = downloaded.fields["2"] || chosen.title || "Untitled Geometry Dash level";
        const description = [downloaded.creator, chosen.id, downloaded.difficulty, downloaded.uploadDate].join(" - ");
        const likes = Number(downloaded.fields["14"] || chosen.likes || 0);
        const safeTitle = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9._ -]/g, "").trim().replace(/\s+/g, "-").slice(0, 100) || "Geometry-Dash-Level";
        const filename = safeTitle + "-" + chosen.id + ".gdlvl";
        await uploadToArchive(env, identifier, filename, downloaded.raw, title, description);
        const archiveUrl = "https://archive.org/details/" + identifier;
        await env.DB.prepare(
          "UPDATE levels SET status = 'uploaded', title = ?, likes = ?, archive_identifier = ?, archive_url = ?, archived_at = ?, last_checked_at = ?, last_error = NULL, level_data = NULL WHERE level_id = ? AND status = 'pending'"
        ).bind(title, likes, identifier, archiveUrl, Date.now(), Date.now(), chosen.id).run();
        uploaded++;
        console.log(JSON.stringify({ event: "level_archived", levelId: chosen.id, title: title, filename: filename, likes: likes, archiveUrl: archiveUrl }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/Geometry Dash returned HTTP 403\b/.test(message)) {
          geometryDashPaused = true;
          // Back off the entire selected haul after a host-wide 403. Only the
          // first level was attempted; the rest are deferred without being
          // marked archived, preventing the same top-ranked row retry loop.
          const haulIds = selected.map(level => level.id);
          const placeholders = haulIds.map(() => "?").join(",");
          await env.DB.prepare(
            "UPDATE levels SET last_error = ?, last_checked_at = ? WHERE status = 'pending' AND level_id IN (" + placeholders + ")"
          ).bind(("Boomlings returned Cloudflare HTTP 403; haul deferred, individual level not attempted: " + message).slice(0, 1000), Date.now(), ...haulIds).run();
          console.error(JSON.stringify({
            event:"geometry_dash_access_blocked",
            levelId:chosen.id,
            deferredCount:haulIds.length,
            error:message.slice(0,420),
            note:"Boomlings returned Cloudflare HTTP 403. Remaining haul was stopped and deferred; no level was marked archived."
          }));
          break;
        }
        failed++;
        await env.DB.prepare(
          "UPDATE levels SET last_error = ?, likes = ?, last_checked_at = ? WHERE level_id = ? AND status = 'pending'"
        ).bind(message.slice(0, 1000), chosen.likes, Date.now(), chosen.id).run();
        console.error(JSON.stringify({ event: "level_archive_failed", levelId: chosen.id, error: message }));
        if (/Internet Archive rate limit \(SlowDown\)|total_tasks_queued exceeds global_limit/i.test(message)) {
          archivePaused = true;
          break;
        }
      }
    }

    const outcome = "uploaded:" + uploaded + ";failed:" + failed + ";skipped:" + skipped + (archivePaused ? ";paused:archive-org-slowdown" : "") + (geometryDashPaused ? ";paused:geometry-dash-cloudflare-403" : "");
    await env.DB.prepare("UPDATE hourly_runs SET finished_at = ?, outcome = ? WHERE hour_slot = ?")
      .bind(Date.now(), outcome, hourSlot).run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await env.DB.prepare("UPDATE hourly_runs SET finished_at = ?, outcome = ? WHERE hour_slot = ?")
      .bind(Date.now(), "failed:" + message.slice(0, 800), hourSlot).run();
    console.error(JSON.stringify({ event: "hourly_failed", error: message }));
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    







    if (request.method === "GET" && url.pathname === "/") {
      const page = HTML.replace("%%PROFILE_URL%%", escapeHtml(profileUrl(env)));
      return new Response(page, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self' https://gdbrowser.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
        }
      });
    }
    if (url.pathname === "/api/levels/check" && request.method === "POST") {
      try {
        return await handleCheckKnown(request, env);
      } catch (error) {
        console.error(JSON.stringify({ event:"duplicate_check_failed", error:error instanceof Error ? error.message : String(error) }));
        return json({ error:(error instanceof Error ? error.message : "The duplicate check failed.").slice(0,350) }, 502);
      }
    }
    if (url.pathname === "/api/levels" && request.method === "POST") {
      try {
        return await handleSubmit(request, env);
      } catch (error) {
        console.error(JSON.stringify({ event: "submission_failed", error: error instanceof Error ? error.message : String(error) }));
        return json({ error: (error instanceof Error ? error.message : "The request failed.").slice(0, 350) }, 502);
      }
    }
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  },
  async scheduled(controller, env) {
    await runHourly(env, controller.scheduledTime);
  }
};