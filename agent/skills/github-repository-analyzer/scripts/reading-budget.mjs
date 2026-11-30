#!/usr/bin/env node
/**
 * Read-only, incremental evidence budget for repository research. Never executes target code.
 * Operations: init, status, read, search, expand.
 * Token usage is an approximation of tool output (characters / 4), NOT API-billed tokens.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {parseArgs,asInt,relativeSafe,readTextLimited,repositoryIndex,relativeSearchScope,sourcePriority} from './lib/common.mjs';

const PRESETS = {
  quick:    {hard:{files:6,lines:600,tokens:4000,minutes:10},initial:{files:3,lines:240,tokens:1500},step:{files:2,lines:200,tokens:1200}},
  standard: {hard:{files:20,lines:2400,tokens:16000,minutes:25},initial:{files:7,lines:700,tokens:6000},step:{files:5,lines:600,tokens:4000}},
  deep:     {hard:{files:50,lines:7000,tokens:45000,minutes:60},initial:{files:12,lines:1500,tokens:9000},step:{files:10,lines:1400,tokens:9000}}
};
const clamp=(x,lo,hi)=>Math.min(hi,Math.max(lo,x));
const tokens=text=>Math.ceil(Buffer.byteLength(text,'utf8')/4); // conservative-ish estimator for CJK/ASCII mixed; not actual usage
class ReadFailure extends Error {
 constructor(diagnostic){super(diagnostic.message);this.diagnostic=diagnostic;}
}
const normalize=p=>p.split(path.sep).join('/');
function classify(p){
 const b=path.posix.basename(p).toLowerCase();
 if (/^readme(\.|$)/i.test(b)) return {kind:'overview',base:100,why:'项目入口与对外声明'};
 if (/architecture|design|overview|adr|rfc|technical|system-?design/i.test(p) && /\.mdx?$/.test(b)) return {kind:'architecture',base:95,why:'架构/设计文档'};
 if (/^(package\.json|pyproject\.toml|go\.mod|cargo\.toml|pom\.xml|build\.gradle|requirements\.txt)$/i.test(b)) return {kind:'manifest',base:72,why:'技术栈/依赖'};
 if (/^(main|index|server|app|cli|bootstrap|__main__)\.(ts|js|mjs|py|go|rs)$/i.test(b) || /^(cmd|bin)\//.test(p)) return {kind:'entry',base:68,why:'候选执行入口'};
 if (/\b(test|tests|spec|specs|__tests__)\b|\.(test|spec)\./i.test(p)) return {kind:'test',base:32,why:'验证行为的测试'};
 if (/\.(md|mdx)$/.test(b)) return {kind:'documentation',base:42,why:'补充文档'};
 if (/\.(ts|tsx|js|mjs|py|go|rs|java|kt|c|cpp|cs|rb|php)$/.test(b)) return {kind:'implementation',base:35,why:'候选实现代码'};
 return {kind:'other',base:8,why:'按需阅读'};
}
function priority(files,goal){
 const codeGoal=/源码|架构|调用|机制|实现|流程|安全|并发|隔离|architecture|source|implementation|workflow|call|mechanism|security|concurren|isolation/i.test(goal||'');
 const words=(goal||'').toLowerCase().match(/[a-z0-9_]{3,}|[\u4e00-\u9fff]{2,}/g)||[];
 const list=files.filter(f=>f.kind!=='binary').map(f=>{
   const cls=classify(f.path);
   const pathLow=f.path.toLowerCase();
   const matches=words.filter(w=>pathLow.includes(w));
   const score=cls.base+(codeGoal && ['entry','implementation'].includes(cls.kind)?80:0)+Math.min(40,matches.length*12) - (f.size_bytes > 150000 ? 15 : 0);
   return {path:f.path,score,kind:cls.kind,why:cls.why+(matches.length?`; 目标词匹配: ${matches.slice(0,3).join(', ')}`:'')};
 });
 return list.sort((a,b)=>b.score-a.score || a.path.localeCompare(b.path));
}
function load(file){const data=JSON.parse(fs.readFileSync(path.resolve(file),'utf8')); if(data.schema_version!=='1.0' || !data.repository?.local_path) throw new Error('Invalid budget state'); return data;}
function save(file,state){const dest=path.resolve(file), tmp=dest+`.${process.pid}.tmp`; fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(tmp,JSON.stringify(state,null,2)+'\n');fs.renameSync(tmp,dest);}
function ensureCommit(s){
 if(!s.repository.commit)return;
 const current=execFileSync('git',['-C',s.repository.local_path,'rev-parse','HEAD'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim();
 if(current!==s.repository.commit)throw new Error('Repository HEAD changed since snapshot. Reinitialize budget on the new commit.');
}
function age(s){return (Date.now()-Date.parse(s.started_at))/60000;}
function remaining(s,scope){const lim=scope==='hard'?s.hard:s.tranche; return Object.fromEntries(['files','lines','tokens'].map(k=>[k,Math.max(0,lim[k]-s.usage[k])]));}
function gate(s,cost){
 if(age(s)>s.hard.minutes)throw new ReadFailure({code:'REPOSITORY_TIME_LIMIT',message:'阅读时间已用尽，请停止取证并记录未解问题。'});
 for(const k of ['files','lines','tokens']){
   for(const [limit,code] of [[s.hard[k],'REPOSITORY_HARD_LIMIT'],[s.tranche[k],'REPOSITORY_TRANCHE_EXCEEDED']]){
    if(s.usage[k]+cost[k]>limit)throw new ReadFailure({code,dimension:k,used:s.usage[k],requested:cost[k],limit,remaining:Math.max(0,limit-s.usage[k]),message:code==='REPOSITORY_HARD_LIMIT'?'本次读取超过硬上限，请缩小读取范围或结束取证；不能扩展硬上限。':'本次读取超过当前分段额度，请缩小读取范围，或说明重要未解问题后申请扩展。'});
   }
 }
}
function progress(s){
 const byPath=new Map();
 for(const read of s.reads){
  if(read.kind!=='read'||!Number.isInteger(read.start)||!Number.isInteger(read.end)||!Number.isInteger(read.total))continue;
  if(!byPath.has(read.path))byPath.set(read.path,{path:read.path,totalLines:read.total,ranges:[]});
  const item=byPath.get(read.path);item.totalLines=Math.max(item.totalLines,read.total);item.ranges.push([read.start,read.end]);
 }
 return [...byPath.values()].map(item=>{
  const merged=[];
  for(const [start,end] of item.ranges.sort((a,b)=>a[0]-b[0])){const last=merged.at(-1);if(last&&start<=last[1]+1)last[1]=Math.max(last[1],end);else merged.push([start,end]);}
  let next=1;for(const [start,end] of merged){if(start>next)break;next=Math.max(next,end+1);}
  return {...item,ranges:merged,complete:next>item.totalLines,nextUnread:next>item.totalLines?null:{start:next,end:Math.min(item.totalLines,next+79,(merged.find(([start])=>start>next)?.[0]??Infinity)-1)}};
 });
}
function status(s){
 const readProgress=progress(s), byPath=new Map(readProgress.map(p=>[p.path,p]));
 const candidates=[...s.candidates];
 for(const item of readProgress)if(!item.complete&&!candidates.some(c=>c.path===item.path)){const cls=classify(item.path);candidates.push({path:item.path,kind:cls.kind,score:cls.base,why:cls.why});}
 const nextCandidates=candidates.filter(c=>!byPath.get(c.path)?.complete).map(c=>{
  const item=byPath.get(c.path);return {...c,score:c.score+(item&&!item.complete&&['entry','implementation'].includes(c.kind)?40:0),...(item?{readRanges:item.ranges,nextUnread:item.nextUnread}:{})};
 }).sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path));
 return {
  mode:s.mode,goal:s.goal,commit:s.repository.commit,age_minutes:Math.round(age(s)*10)/10,
  hard:s.hard,current_tranche:s.tranche,usage:s.usage,
  remaining_current:remaining(s,'current'),remaining_hard:remaining(s,'hard'),
  reads:s.reads.length,expansions:s.expansions,
  read_progress:readProgress,next_candidates:nextCandidates.slice(0,12),index_coverage:s.indexCoverage,
  warnings:s.warnings,
  stop_if:'No high-impact unanswered questions; evidence sufficient; hard cap or time reached; no credible new evidence path.'
 };
}
function debit(s,kind,display,pathName,lineCount,window={}){
 const cost={files:pathName && !s.usage.paths.includes(pathName)?1:0,lines:lineCount,tokens:tokens(display)};
 gate(s,cost);
 s.usage.files+=cost.files;s.usage.lines+=cost.lines;s.usage.tokens+=cost.tokens;s.usage.calls++;
 if(cost.files)s.usage.paths.push(pathName);
 s.reads.push({kind,path:pathName||null,lines:lineCount,estimated_tokens:cost.tokens,...window,at:new Date().toISOString()});
}
function init(args){
 if(!args.snapshot || !args.out)throw new Error('init requires --snapshot snapshot.json --out budget.json');
 const snap=JSON.parse(fs.readFileSync(path.resolve(args.snapshot),'utf8'));
 const mode=args.mode||snap.mode||'standard';if(!PRESETS[mode])throw new Error('Invalid mode');
 const preset=PRESETS[mode];
 const hard={...preset.hard};
 for(const k of ['files','lines','tokens','minutes'])if(args[`max-${k}`]!==undefined)hard[k]=asInt(args[`max-${k}`],hard[k],1,{files:1000,lines:100000,tokens:500000,minutes:240}[k]);
 const tranche=Object.fromEntries(['files','lines','tokens'].map(k=>[k,Math.min(hard[k],preset.initial[k])]));
 const state={schema_version:'1.0',mode,goal:args.goal||'项目用途、关键架构与可信技术机制',started_at:new Date().toISOString(),repository:snap.repository,hard,tranche,
  usage:{files:0,lines:0,tokens:0,calls:0,paths:[]},reads:[],expansions:[],warnings:snap.scan_warnings||[],
  fileIndex:snap.file_index||null,indexCoverage:snap.index_coverage||{complete:false,reasons:['legacy_sample']},candidates:priority(snap.file_index||snap.file_map||[],args.goal||'')};
 save(args.out,state);console.log(JSON.stringify({state:path.resolve(args.out),...status(state)},null,2));
}
function read(s,a){
 if(!a.path)throw new Error('read requires --path');
 ensureCommit(s);
 const filename=relativeSafe(s.repository.local_path,a.path),body=readTextLimited(filename,512*1024),lines=body.split(/\r?\n/);
 const count=lines.length-(lines.at(-1)===''?1:0);
 if(count<1)throw new Error('Empty source file');
 const start=asInt(a.start,1,1,count),end=Math.min(count,asInt(a.end,Math.min(start+79,count),start,start+299));
 let display=`# ${a.path} (${start}-${end}/${count})\n`;
 for(let i=start;i<=end;i++)display+=`${String(i).padStart(5)} | ${lines[i-1]}\n`;
 try {debit(s,'read',display,normalize(a.path),end-start+1,{start,end,total:count});}
 catch(error){
  if(error instanceof ReadFailure && error.diagnostic.dimension && error.diagnostic.dimension!=='files'){
   let estimated= tokens(`# ${a.path} (${start}-${end}/${count})\n`),allowed=start-1;
   const remainingTokens=Math.min(s.hard.tokens,s.tranche.tokens)-s.usage.tokens;
   const remainingLines=Math.min(s.hard.lines,s.tranche.lines)-s.usage.lines;
   for(let i=start;i<=end && i-start<remainingLines;i++){
    estimated+=tokens(`${String(i).padStart(5)} | ${lines[i-1]}\n`);
    if(estimated>remainingTokens)break;
    allowed=i;
   }
   if(allowed>=start)error.diagnostic.suggestedEnd=allowed;
  }
  throw error;
 }
 return display;
}
function search(s,a){
 if(!a.query || a.query.length>150)throw new Error('search requires --query (<=150 chars)');
 ensureCommit(s);
 const scope=relativeSearchScope(s.repository.local_path,a.path),scopeName=a.path||'.';
 let indexed;
 if(a.path && fs.statSync(scope).isFile()) {relativeSafe(s.repository.local_path,a.path);indexed={files:[{path:a.path}],coverage:{complete:true,reasons:[]}};}
 else if(a.path){const found=repositoryIndex(scope);indexed={...found,files:found.files.map(f=>({...f,path:`${a.path}/${f.path}`}))};}
 else indexed=s.fileIndex?{files:s.fileIndex,coverage:s.indexCoverage}:repositoryIndex(scope);
 const files=indexed.files.filter(f=>f.kind!=='binary').sort((a,b)=>sourcePriority(b.path)-sourcePriority(a.path)||a.path.localeCompare(b.path));
 const key=createHash('sha256').update(JSON.stringify([s.repository.commit,scopeName,a.query])).digest('hex');
 let fileOffset=0,lineOffset=0,priorSkipped=0;
 if(a.cursor){
  if(s.searchCursors?.[a.cursor]!==key)throw new Error('Invalid source path search cursor');
  let cursor;try{cursor=JSON.parse(Buffer.from(a.cursor,'base64url').toString('utf8'));}catch{throw new Error('Invalid source path search cursor');}
  if(cursor.key!==key||!Number.isInteger(cursor.file)||cursor.file<0||cursor.file>files.length||!Number.isInteger(cursor.line)||cursor.line<0||cursor.line>262144||(cursor.skipped!==undefined&&(!Number.isInteger(cursor.skipped)||cursor.skipped<0||cursor.skipped>50000)))throw new Error('Invalid source path search cursor');
  fileOffset=cursor.file;lineOffset=cursor.line;priorSkipped=cursor.skipped||0;
 }
 const maxMatches=asInt(a['max-matches'],12,1,25),output=[];
 let inspected=0,skipped=0,next=null;
 for(let f=fileOffset;f<files.length;f++){
  if(inspected>=1000){next={key,file:f,line:0};break;}
  inspected++;
  try{
   const filename=relativeSafe(s.repository.local_path,files[f].path),lines=readTextLimited(filename,256*1024).split(/\r?\n/);
   if(lines.at(-1)==='')lines.pop();
   for(let i=f===fileOffset?lineOffset:0;i<lines.length;i++)if(lines[i].toLowerCase().includes(a.query.toLowerCase())){
    output.push(`${files[f].path}:${i+1}: ${lines[i].slice(0,240)}`);
    if(output.length>=maxMatches){
     if(i+1<lines.length)next={key,file:f,line:i+1};else if(f+1<files.length)next={key,file:f+1,line:0};
     break;
    }
   }
  }catch{skipped++;}
  if(output.length>=maxMatches)break;
 }
 const coverage={scope:scopeName,complete:!next&&indexed.coverage.complete&&priorSkipped+skipped===0,indexComplete:indexed.coverage.complete,indexReasons:indexed.coverage.reasons,examined:inspected,skipped,skippedTotal:priorSkipped+skipped,nextCursor:next?Buffer.from(JSON.stringify({...next,skipped:priorSkipped+skipped})).toString('base64url'):null};
 const display=`# search: ${a.query} (${output.length} matches; ${inspected} examined; ${skipped} skipped)\n# coverage: ${JSON.stringify(coverage)}\n${output.join('\n')}\n`;
 debit(s,'search',display,null,output.length);
 if(coverage.nextCursor){s.searchCursors??={};s.searchCursors[coverage.nextCursor]=key;}
 return display;
}
function expand(s,a){
 const impact=a.impact||'high';
 if(impact!=='high' || !(a.question||'').trim() || !(a.reason||'').trim())throw new Error('expand requires --impact high --question <important unresolved question> --reason <new evidence lead>');
 if(age(s)>s.hard.minutes)throw new Error('Time budget exhausted; no expansion allowed');
 const step=PRESETS[s.mode].step;
 const before={...s.tranche};
 for(const k of ['files','lines','tokens'])s.tranche[k]=clamp(s.tranche[k]+step[k],0,s.hard[k]);
 if(['files','lines','tokens'].every(k=>before[k]===s.tranche[k]))throw new Error('Already at hard cap; no expansion allowed');
 s.expansions.push({at:new Date().toISOString(),impact,question:a.question,reason:a.reason,before,after:{...s.tranche}});
}
function main(){
 const [cmd,...args]=process.argv.slice(2);const a=parseArgs(args);
 if(cmd==='init'){init(a);return;}
 if(!a.state)throw new Error('Usage: reading-budget.mjs <status|read|search|expand> --state budget.json [options]');
 const s=load(a.state);let displayed;
 if(cmd==='read')displayed=read(s,a);
 else if(cmd==='search')displayed=search(s,a);
 else if(cmd==='expand')expand(s,a);
 else if(cmd!=='status')throw new Error(`Unknown operation ${cmd}`);
 if(cmd!=='status')save(a.state,s);
 if(displayed)process.stdout.write(displayed);
 else console.log(JSON.stringify(status(s),null,2));
}
try{main();}catch(e){
 const error=e instanceof ReadFailure?e.diagnostic:
  e.code==='ENOENT'?{code:'REPOSITORY_SOURCE_NOT_FOUND',message:'文件不存在，请根据目录或搜索结果选择实际路径。'}:
  /^Expected integer|^Empty source/.test(e.message)?{code:'REPOSITORY_INVALID_RANGE',message:'行号范围无效，请使用文件实际范围内的正整数，每次不超过300行。'}:
  /Sensitive|ignored|outside|escapes|regular|Binary|byte scan|HEAD changed|source path/.test(e.message)?{code:'REPOSITORY_SOURCE_UNAVAILABLE',message:'资料路径不可读取、超出文件限制或快照已改变，请选择可用资料。'}:
  {code:'REPOSITORY_READ_FAILED',message:'读取未完成，请核对操作或结束取证并保留缺口。'};
 console.log(JSON.stringify({error}));
 console.error(`[reading-budget] ${error.code}`);process.exitCode=1;
}
