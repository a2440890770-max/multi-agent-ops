import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync,spawnSync} from 'node:child_process';

const here=path.dirname(fileURLToPath(import.meta.url));
const scripts=path.resolve(here,'../scripts');
const run=(script,args)=>execFileSync(process.execPath,[path.join(scripts,script),...args],{encoding:'utf8'});
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'github-analyzer-smoke-'));
function fixture(base) {
  const repo=path.join(base,'repo');fs.mkdirSync(path.join(repo,'src'),{recursive:true});
  fs.writeFileSync(path.join(repo,'README.md'),'# Demo\n\nClaims a useful feature.\n');
  fs.writeFileSync(path.join(repo,'package.json'),JSON.stringify({name:'demo',dependencies:{express:'1.0.0'},scripts:{test:'echo no'}},null,2));
  fs.writeFileSync(path.join(repo,'src/index.ts'),'export function add(a:number,b:number) {\n  return a+b;\n}\n');
  fs.writeFileSync(path.join(repo,'.env'),'PASSWORD=should-never-appear\n');
  fs.symlinkSync('/etc/passwd',path.join(repo,'src/outside.txt'));
  return repo;
}
function report() {return {
 schema_version:'1.0',repository:{name:'demo',url:null,commit:null,analyzed_at:new Date().toISOString(),mode:'standard'},
 summary:{one_liner:'A demo adder',purpose:'Small example',target_users:'developers'},tech_stack:[],
 architecture:{overview:'single module',modules:[]},findings:[{claim:'Implements add()',status:'verified',rationale:'',evidence:[{path:'src/index.ts',line_start:1,line_end:3,commit:null}]}],
 strengths:[],risks:[],unknowns:[],content_handoff:{audience:'developers',key_takeaways:['An add function'],reusable_ideas:[],do_not_claim:[]},limitations:[]
};}

test('snapshot collects bounded safe evidence and does not leak .env or follow symlinks',()=>{
 const base=temp();try {const repo=fixture(base);const out=path.join(base,'analysis');
  run('repo-scan.mjs',['--repo',repo,'--mode','standard','--out',out]);
  const s=JSON.parse(fs.readFileSync(path.join(out,'snapshot.json'),'utf8'));
  assert.equal(s.repository.commit,null);assert.equal(s.manifests[0].package_name,'demo');
  assert.ok(s.file_map.some(x=>x.path==='src/index.ts'));
  assert.ok(!s.file_map.some(x=>x.path==='.env' || x.path==='src/outside.txt'));
  assert.ok(!JSON.stringify(s).includes('should-never-appear'));
  assert.match(run('inspect-source.mjs',['--repo',repo,'--search','return a+b']),/src\/index.ts:2:/);
  const outside=spawnSync(process.execPath,[path.join(scripts,'inspect-source.mjs'),'--repo',repo,'--path','src/outside.txt'],{encoding:'utf8'});
  assert.notEqual(outside.status,0);
 } finally {fs.rmSync(base,{recursive:true,force:true});}
});

test('report validates code lines and rejects out of bounds',()=>{
 const base=temp();try {const repo=fixture(base),file=path.join(base,'report.json'),md=path.join(base,'report.md');
  fs.writeFileSync(file,JSON.stringify(report()));
  const ok=JSON.parse(run('validate-report.mjs',['--repo',repo,'--report',file,'--strict','true']));assert.equal(ok.valid,true);
  run('render-report.mjs',['--report',file,'--out',md]); assert.match(fs.readFileSync(md,'utf8'),/Implements add\(\)/);
  const bad=report();bad.findings[0].evidence[0].line_end=999;fs.writeFileSync(file,JSON.stringify(bad));
  const fail=spawnSync(process.execPath,[path.join(scripts,'validate-report.mjs'),'--repo',repo,'--report',file],{encoding:'utf8'});
  assert.notEqual(fail.status,0);assert.match(fail.stdout,/invalid line range|line_end 999 exceeds/);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});


test('direct lookup refuses ignored dependency folders and binary files',()=>{
 const base=temp();try {const repo=fixture(base);
  fs.mkdirSync(path.join(repo,'node_modules'),{recursive:true});
  fs.writeFileSync(path.join(repo,'node_modules','leak.js'),'const password = 123;\n');
  fs.writeFileSync(path.join(repo,'src','asset.png'),Buffer.from([0,1,2]));
  for (const bad of ['node_modules/leak.js','src/asset.png','../elsewhere']) {
    const res=spawnSync(process.execPath,[path.join(scripts,'inspect-source.mjs'),'--repo',repo,'--path',bad],{encoding:'utf8'});
    assert.notEqual(res.status,0, bad);
  }
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});

test('report rejects a commit different from local checked-out git HEAD',()=>{
 const base=temp();try {const repo=fixture(base);
  const git=(...a)=>execFileSync('git',['-C',repo,...a],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');git('add','.');
  execFileSync('git',['-C',repo,'-c','user.name=test','-c','user.email=test@example.invalid','commit','-qm','init']);
  const expected=git('rev-parse','HEAD');
  const good=report();good.repository.commit=expected;good.findings[0].evidence[0].commit=expected;
  const file=path.join(base,'report.json');fs.writeFileSync(file,JSON.stringify(good));
  assert.equal(JSON.parse(run('validate-report.mjs',['--repo',repo,'--report',file])).valid,true);
  const bad=report();bad.repository.commit='a'.repeat(40);bad.findings[0].evidence[0].commit='a'.repeat(40);
  fs.writeFileSync(file,JSON.stringify(bad));
  const res=spawnSync(process.execPath,[path.join(scripts,'validate-report.mjs'),'--repo',repo,'--report',file],{encoding:'utf8'});
  assert.notEqual(res.status,0);assert.match(res.stdout,/does not match checked-out HEAD/);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});

test('dynamic budget ranks files, meters reads and searches, and refuses sensitive paths',()=>{
 const base=temp();try{
  const repo=fixture(base),out=path.join(base,'work');
  fs.mkdirSync(path.join(repo,'docs'),{recursive:true});
  fs.writeFileSync(path.join(repo,'docs','architecture.md'),'# Architecture\nCentral architecture notes.\n');
  run('repo-scan.mjs',['--repo',repo,'--mode','standard','--out',out]);
  const state=path.join(out,'budget.json');
  run('reading-budget.mjs',['init','--snapshot',path.join(out,'snapshot.json'),'--out',state,'--mode','standard','--goal','architecture']);
  const before=JSON.parse(run('reading-budget.mjs',['status','--state',state]));
  assert.equal(before.hard.files,20);
  assert.equal(before.current_tranche.files,7);
  assert.equal(before.current_tranche.tokens,6000);
  assert.equal(before.hard.tokens,16000);
  assert.ok(before.next_candidates.slice(0,3).some(x=>x.path==='README.md'));
  assert.ok(before.next_candidates.find(x=>x.path==='docs/architecture.md')?.score>=95);
  assert.match(run('reading-budget.mjs',['read','--state',state,'--path','src/index.ts','--start','1','--end','3']),/return a\+b/);
  const searched=run('reading-budget.mjs',['search','--state',state,'--query','architecture']);
  assert.match(searched,/docs\/architecture.md:1/);
  const after=JSON.parse(run('reading-budget.mjs',['status','--state',state]));
  assert.equal(after.usage.files,1);
  assert.ok(after.usage.tokens>0);
  assert.equal(after.usage.lines,5); // 3 source lines + 2 search hits
  assert.equal(after.usage.calls,2);
  const sensitive=spawnSync(process.execPath,[path.join(scripts,'reading-budget.mjs'),'read','--state',state,'--path','.env'],{encoding:'utf8'});
  assert.notEqual(sensitive.status,0);
  assert.equal(JSON.parse(sensitive.stdout).error.code,'REPOSITORY_SOURCE_UNAVAILABLE');
  assert.equal(JSON.parse(run('reading-budget.mjs',['status','--state',state])).usage.calls,2);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});

test('dynamic budget limits a read, then extends only on justified high-impact unknown',()=>{
 const base=temp();try{
  const repo=fixture(base),out=path.join(base,'work');
  run('repo-scan.mjs',['--repo',repo,'--mode','quick','--out',out]);
  const state=path.join(out,'budget.json');
  run('reading-budget.mjs',['init','--snapshot',path.join(out,'snapshot.json'),'--out',state,'--mode','quick','--max-lines','5']);
  const budgeted=(...a)=>spawnSync(process.execPath,[path.join(scripts,'reading-budget.mjs'),...a],{encoding:'utf8'});
  const first=budgeted('read','--state',state,'--path','src/index.ts','--start','1','--end','3');
  assert.equal(first.status,0);
  const denied=budgeted('read','--state',state,'--path','README.md','--start','1','--end','3');
  assert.notEqual(denied.status,0);assert.equal(JSON.parse(denied.stdout).error.code,'REPOSITORY_HARD_LIMIT');
  assert.equal(JSON.parse(denied.stdout).error.dimension,'lines');
  const invalid=budgeted('expand','--state',state,'--impact','low','--question','why','--reason','lead');
  assert.notEqual(invalid.status,0);
  const expanded=budgeted('expand','--state',state,'--impact','high','--question','Verify entry point','--reason','Concrete function found');
  assert.equal(expanded.status,0);
  const st=JSON.parse(run('reading-budget.mjs',['status','--state',state]));
  assert.equal(st.expansions.length,1);
  assert.equal(st.hard.lines,5);
  assert.equal(st.current_tranche.lines,5);
  assert.equal(st.usage.lines,3);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});

test('report optionally validates a non-fabricated reading-budget structure',()=>{
 const base=temp();try{
  const repo=fixture(base),file=path.join(base,'report.json');
  const r=report();r.reading_budget={mode:'standard',estimated_tokens:100,files_read:2,lines_returned:15,read_calls:3,elapsed_minutes:1.2,expansions:0,stop_reason:'Enough evidence',coverage_note:'Sample only'};
  fs.writeFileSync(file,JSON.stringify(r));
  assert.equal(JSON.parse(run('validate-report.mjs',['--repo',repo,'--report',file])).valid,true);
  r.reading_budget.estimated_tokens=-3;fs.writeFileSync(file,JSON.stringify(r));
  const bad=spawnSync(process.execPath,[path.join(scripts,'validate-report.mjs'),'--repo',repo,'--report',file],{encoding:'utf8'});
  assert.notEqual(bad.status,0);
  assert.match(bad.stdout,/reading_budget.estimated_tokens/);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});

test('soft tranche blocks expensive reads and high-impact expansion unlocks more within hard cap',()=>{
 const base=temp();try{
  const repo=fixture(base),out=path.join(base,'work');
  fs.writeFileSync(path.join(repo,'src','long.ts'),Array.from({length:350},(_,i)=>`export const item${i} = ${i};`).join('\n')+'\n');
  run('repo-scan.mjs',['--repo',repo,'--mode','quick','--out',out]);
  const state=path.join(out,'budget.json');
  run('reading-budget.mjs',['init','--snapshot',path.join(out,'snapshot.json'),'--out',state,'--mode','quick']);
  const budgeted=(...a)=>spawnSync(process.execPath,[path.join(scripts,'reading-budget.mjs'),...a],{encoding:'utf8'});
  const denied=budgeted('read','--state',state,'--path','src/long.ts','--start','1','--end','245');
  assert.notEqual(denied.status,0);assert.equal(JSON.parse(denied.stdout).error.code,'REPOSITORY_TRANCHE_EXCEEDED');
  assert.ok(JSON.parse(denied.stdout).error.suggestedEnd>0 && JSON.parse(denied.stdout).error.suggestedEnd<=240);
  const update=budgeted('expand','--state',state,'--impact','high','--question','Need inspect a long implementation','--reason','Specific method present in this file');
  assert.equal(update.status,0);
  const smaller=budgeted('read','--state',state,'--path','src/long.ts','--start','1','--end','80');
  assert.equal(smaller.status,0);
  const st=JSON.parse(run('reading-budget.mjs',['status','--state',state]));
  assert.equal(st.usage.files,1);assert.equal(st.usage.lines,80);
  assert.equal(st.expansions.length,1);
  assert.ok(st.current_tranche.lines>240);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});
