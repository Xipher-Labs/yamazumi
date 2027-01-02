import { test } from "node:test";
import assert from "node:assert/strict";
import { convert } from "../integrations/effort/import.mjs";
import { effort } from "../src/effort.ts";

const sha = "a".repeat(40), repository = "example/demo";
const event = { repository:{full_name:repository},deployment:{id:1,sha,environment:"production"},deployment_status:{state:"success"} };
const task = {id:"ENG-1",team:"core",timeComplete:true,deploymentId:1,accepted:{sha,ref:"check-42"}};
const start = "2026-01-01T11:00:00+01:00", end = "2026-01-01T10:30:00Z";
const link = {person:"alias",task:task.id};
const input = {repository,tasks:[task],deploymentEvents:[event],links:{"clockify:1":link,"toggl:2":link},
 clockify:[{id:1,timeInterval:{start,end},description:"private"}],toggl:[{id:2,start,stop:end}]};

test("deployment and QA revision match, both providers normalize into one interval",()=>{
  const result=convert(input);
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.equal(effort(result,"alias").recordedMinutes,30);
  assert.equal(effort(result,"alias").verifiedTasksTouched,1);
});
test("staging, failure and stale acceptance cannot verify outcomes",()=>{
  for(const change of [{deploymentEvents:[{...event,deployment:{...event.deployment,environment:"staging"}}]},
    {deploymentEvents:[{...event,deployment_status:{state:"failure"}}]},
    {tasks:[{...task,accepted:{sha:"b".repeat(40),ref:"stale"}}]}]){
    assert.equal(effort(convert({...input,...change}),"alias").verifiedTasksTouched,0);
  }
});
test("reject missing mappings, running timers and ambiguous deployments",()=>{
  for (const change of [{links:{}},{toggl:[]},{toggl:[{id:2,start,stop:null}]},
    {deploymentEvents:[event,event]},{repository:"other/demo"}]) assert.throws(()=>convert({...input,...change}));
});
