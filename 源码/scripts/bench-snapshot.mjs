// node scripts/bench-snapshot.mjs. Synthetic metadata only, no desktop profile.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { shareMetadata } from "../src/core/cache.mjs";
import { writeSnapshot, snapshotRows } from "../src/core/snapshot.mjs";
import { evaluateRule } from "../src/core/rules.mjs";
import { defaultFilters, filterMap } from "../src/core/filters.mjs";

const rule = {all:[{field:"score",op:"gte",value:80},{any:["anime","tech"].map((tag,i)=>({all:[
  {field:"tags",op:"contains",value:tag},
  {someDifficulty:{all:[{field:"characteristic",op:"eq",value:"Standard"},
    {field:"nps",op:i?"gte":"lte",value:i?6:4}]}},
]}))}]};

function* data(count, covers) {
  for (let i=0; i<count; i++) {
    const id=i.toString(16);
    const version={hash:id.padStart(40,"0"),state:"Published",
      diffs:[{characteristic:"Standard",difficulty:"Expert",nps:i%2?7:3}]};
    if (covers) version.coverURL="data:image/png;base64,"+"A".repeat(768);
    yield {id,metadata:{songName:"曲目 "+id,levelAuthorName:"Mapper",bpm:135},
      stats:{score:.8,upvotes:i},tags:[i%4<2?"anime":"tech"],versions:[version]};
  }
}

async function measure(count,covers) {
  const root=await mkdtemp(path.join(os.tmpdir(),"bs-measure-"));
  try {
    const file=path.join(root,"sample.bssnap");
    let start=performance.now();
    let rawBytes=0, legacy=0;
    const filters=defaultFilters();
    for (const map of data(count,covers)) {
      rawBytes+=Buffer.byteLength(JSON.stringify(map))+1;
      if (filterMap(map,filters)) legacy++;
    }
    assert.equal(legacy,count);
    const flatMs=performance.now()-start;
    start=performance.now();
    const plain=await writeSnapshot(file,data(count,covers),{gzip:false});
    const writeMs=performance.now()-start;
    start=performance.now();
    const m=await writeSnapshot(path.join(root,"gz.bssnap"),data(count,covers));
    const gzipMs=performance.now()-start;
    assert.equal(plain.rawBytes,m.rawBytes);
    let rows=0, matches=0, firstMs=0, ruleMs=0, normalizeMs=0;
    start=performance.now();
    for await(const map of snapshotRows(path.join(root,"gz.bssnap"))) {
      const a=performance.now(), normalized=shareMetadata(map), b=performance.now();
      const decision=evaluateRule(normalized,rule);
      ruleMs+=performance.now()-b;
      normalizeMs+=b-a;
      assert.equal(map.id,rows.toString(16));
      assert.equal(map.versions[0].hash,map.id.padStart(40,"0"));
      if(decision.status==="match") {
        if(!matches) firstMs=performance.now()-start;
        assert.ok(rows%4===0||rows%4===3);
        matches++;
      }
      rows++;
    }
    assert.equal(rows,count);
    assert.equal(matches,count/2);
    const totalMs=performance.now()-start;
    return {rawBytes,gzipBytes:m.bytes,chunks:m.chunkCount,legacyLimited:rawBytes>50*1024*1024,
      flatMs,writeMs,gzipMs,firstMs,readOtherMs:totalMs-ruleMs-normalizeMs,normalizeMs,ruleMs,totalMs,
      rssMiB:process.resourceUsage().maxRSS/1024};
  } finally { await rm(root,{recursive:true,force:true}); }
}

if (process.argv[2]) {
  console.log(JSON.stringify(await measure(Number(process.argv[2]),process.argv[3]==="true")));
} else {
  for(const count of [10000,100000]) for(const covers of [false,true]) {
    const runs=Array.from({length:3},()=>{
      const child=spawnSync(process.execPath,[process.argv[1],String(count),String(covers)],{encoding:"utf8"});
      if(child.status!==0) throw Error(child.stderr);
      return JSON.parse(child.stdout);
    });
    const result={count,covers};
    for(const key of Object.keys(runs[0])) {
      const values=runs.map(r=>r[key]).sort((a,b)=>a-b);
      const n=values[key==="rssMiB"?2:1];
      result[key]=typeof n==="number"?Number(n.toFixed(1)):n;
    }
    console.log(JSON.stringify(result));
  }
}
