import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {repositoryIndex} from '../scripts/lib/common.mjs';
const scripts=fileURLToPath(new URL('../scripts/',import.meta.url));
const run=(name,args)=>execFileSync(process.execPath,[path.join(scripts,name),...args],{encoding:'utf8'});
function fixture(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'repository-navigation-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));const repo=path.join(base,'repo'),out=path.join(base,'out');fs.mkdirSync(repo);return {base,repo,out};}
function put(repo,file,text){fs.mkdirSync(path.dirname(path.join(repo,file)),{recursive:true});fs.writeFileSync(path.join(repo,file),text);}
function scan(f){run('repo-scan.mjs',['--repo',f.repo,'--out',f.out,'--mode','standard']);return JSON.parse(fs.readFileSync(path.join(f.out,'snapshot.json')));}
function init(f){const state=path.join(f.out,'budget.json');run('reading-budget.mjs',['init','--snapshot',path.join(f.out,'snapshot.json'),'--out',state,'--goal','验证核心源码实现与调用关系']);return state;}
const status=state=>JSON.parse(run('reading-budget.mjs',['status','--state',state]));
function search(state,query,extra=[]){const text=run('reading-budget.mjs',['search','--state',state,'--query',query,...extra]);const coverage=JSON.parse(text.split('\n').find(x=>x.startsWith('# coverage: ')).slice(12));return {text,coverage,hits:text.split('\n').filter(x=>x&&!x.startsWith('#'))};}

for(const implementation of ['packages/engine/src/dispatch.ts','runtime/pipeline.py','crates/service/src/driver.rs']){
 test(`大量文档不隐藏核心源码或其 manifest：${implementation}`,t=>{
  const f=fixture(t);put(f.repo,'README.md','# Purpose\n');put(f.repo,'package.json','{"name":"root"}');
  for(let i=0;i<1100;i++)put(f.repo,`docs/reference/${String(i).padStart(4,'0')}.md`,'background documentation\n');
  put(f.repo,implementation,'function unique_control_point() {}\n');
  const manifest=path.posix.dirname(implementation)+'/package.json';put(f.repo,manifest,'{"name":"engine"}');
  const snap=scan(f);assert.equal(snap.file_map.length,350);assert.equal(snap.coverage.hit_file_cap,true);
  assert.equal(snap.index_coverage.complete,true);assert.ok(snap.file_index.length>1000);
  assert.ok(snap.file_map.some(f=>f.path===implementation));assert.ok(snap.manifests.some(f=>f.path===manifest));
  const state=init(f),initial=status(state);assert.ok(initial.next_candidates.some(c=>c.path===implementation));
  const found=search(state,'unique_control_point',['--path',path.posix.dirname(implementation)]);
  assert.match(found.text,new RegExp(implementation.replaceAll('.','\\.')));assert.equal(found.coverage.complete,true);
  assert.equal(status(state).hard.tokens,16000);assert.equal(status(state).usage.files,0); // search is a clue, not source evidence
 });
}

test('扫描范围到达 1000 文件时返回分页；零命中不被标为全仓不存在',t=>{
 const f=fixture(t);
 for(let i=0;i<1005;i++)put(f.repo,`engine/module${String(i).padStart(4,'0')}.ts`,i===1004?'export const final_control_point = true;\n':'export const other = 0;\n');
 scan(f);const state=init(f),first=search(state,'final_control_point');
 assert.equal(first.hits.length,0);assert.equal(first.coverage.complete,false);assert.ok(first.coverage.nextCursor);
 const second=search(state,'final_control_point',['--cursor',first.coverage.nextCursor]);
 assert.equal(second.hits.length,1);assert.match(second.text,/module1004\.ts:1:/);assert.equal(second.coverage.complete,true);
});

test('搜索在同一文件中命中上限后分页，所有匹配行均返回且不重复',t=>{
 const f=fixture(t);put(f.repo,'engine.ts',Array.from({length:27},(_,i)=>`export const match_${i}=true;`).join('\n')+'\n');scan(f);const state=init(f);
 const hits=[];let cursor;
 do {const page=search(state,'match_',['--max-matches','2',...(cursor?['--cursor',cursor]:[])]);hits.push(...page.hits);cursor=page.coverage.nextCursor;}while(cursor);
 assert.equal(hits.length,27);assert.equal(new Set(hits).size,27);assert.equal(status(state).usage.lines,27);
});

test('部分文件保留下一未读窗口，跨窗口合并覆盖后才退出候选',t=>{
 const f=fixture(t);put(f.repo,'engine.ts',Array.from({length:160},(_,i)=>`export const line_${i}=true;`).join('\n')+'\n');scan(f);const state=init(f);
 const read=(start,end)=>run('reading-budget.mjs',['read','--state',state,'--path','engine.ts','--start',String(start),'--end',String(end)]);
 read(1,30);read(61,100);
 let value=status(state);assert.deepEqual(value.read_progress[0].ranges,[[1,30],[61,100]]);
 assert.deepEqual(value.next_candidates.find(c=>c.path==='engine.ts').nextUnread,{start:31,end:60});
 read(31,60);assert.deepEqual(status(state).next_candidates.find(c=>c.path==='engine.ts').nextUnread,{start:101,end:160});
 read(101,160);value=status(state);assert.equal(value.read_progress[0].complete,true);assert.ok(!value.next_candidates.some(c=>c.path==='engine.ts'));
});

test('元数据索引不完整时标注范围，定向搜索可以找回索引外源码',t=>{
 const f=fixture(t);for(let i=0;i<30;i++)put(f.repo,`notes/${i}.md`,'overview\n');put(f.repo,'zzlate/core.ts','export const hidden_entry = true;\n');
 fs.mkdirSync(f.out);const indexed=repositoryIndex(f.repo,{maxFiles:10});assert.equal(indexed.coverage.complete,false);assert.ok(!indexed.files.some(f=>f.path==='zzlate/core.ts'));
 fs.writeFileSync(path.join(f.out,'snapshot.json'),JSON.stringify({schema_version:'1.0',mode:'standard',repository:{local_path:f.repo,commit:null},file_map:indexed.files,file_index:indexed.files,index_coverage:indexed.coverage}));
 const state=init(f),root=search(state,'absent');assert.equal(root.coverage.complete,false);assert.equal(root.coverage.indexComplete,false);
 const scoped=search(state,'hidden_entry',['--path','zzlate']);assert.match(scoped.text,/zzlate\/core\.ts:1:/);assert.equal(scoped.coverage.complete,true);
});

test('搜索范围拒绝越界、依赖、敏感文件与符号链接，分页不能用于不同查询',t=>{
 const f=fixture(t);put(f.repo,'src/entry.ts','match\nmatch\nmatch\n');put(f.repo,'.env','private-token\n');put(f.repo,'node_modules/private.ts','private-token\n');
 fs.symlinkSync('/etc',path.join(f.repo,'outside'));fs.symlinkSync(path.join(f.repo,'src'),path.join(f.repo,'alias'));scan(f);const state=init(f);
 for(const scope of ['../outside','.env','node_modules','outside','alias']){
  const r=spawnSync(process.execPath,[path.join(scripts,'reading-budget.mjs'),'search','--state',state,'--query','private','--path',scope],{encoding:'utf8'});
  assert.notEqual(r.status,0,scope);assert.ok(!r.stdout.includes('private-token'));
 }
 const first=search(state,'match',['--max-matches','1']);const wrong=spawnSync(process.execPath,[path.join(scripts,'reading-budget.mjs'),'search','--state',state,'--query','different','--cursor',first.coverage.nextCursor],{encoding:'utf8'});assert.notEqual(wrong.status,0);
});
