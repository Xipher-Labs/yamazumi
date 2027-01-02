import { test } from "node:test";
import assert from "node:assert/strict";
import { effort } from "../src/effort.ts";

const task = {id:"X",team:"Example",deployment:"release-1",acceptance:"qa-1",timeComplete:true};
const tasks = [task,{...task,id:"Y",reverted:true},{...task,id:"Z",acceptance:undefined}];
const entries = Array.from({length:5},(_,i)=>({task:i?"X":"Y",person:"private"+i,start:"2026-01-01T00:00:00Z",end:"2026-01-01T00:10:00Z"}));

test("human time includes failed work, deduplicates overlaps and requires both evidence references",()=>{
  const result=effort({tasks,entries:[...entries,...entries,{...entries[0],end:"2026-01-01T00:15:00Z"}]});
  assert.equal(result.teams?.[0].humanMinutesPerVerifiedOutcome,55);
  assert.equal(result.teams?.[0].verified,1);
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.equal(effort({tasks,entries:entries.slice(1)}).suppressedTeams,1);
  assert.equal(effort({tasks,entries},"private1").recordedMinutes,10);
});
test("missing time and no outcomes withhold the ratio",()=>{
  for (const change of [{timeComplete:false},{reverted:true}]) {
    assert.equal(effort({tasks:[{...task,...change},...tasks.slice(1)],entries}).teams?.[0].humanMinutesPerVerifiedOutcome,null);
  }
});
test("reject ambiguous time, invalid dates, duplicate tasks and unlinked records",()=>{
  for(const change of [{task:"Z"},{task:"missing"},{start:"2026-02-30T00:00:00Z"}]){
    assert.throws(()=>effort({tasks,entries:[...entries,{...entries[0],...change}]}));
  }
  assert.throws(()=>effort({tasks:[task,task],entries:[]}));
});
