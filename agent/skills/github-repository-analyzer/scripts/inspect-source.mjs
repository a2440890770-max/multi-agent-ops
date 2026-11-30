#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs,relativeSafe,walkFiles,binaryLike,readTextLimited,asInt} from './lib/common.mjs';
function main() {
 const a=parseArgs(process.argv.slice(2));
 if (!a.repo || (!a.path && !a.search) || (a.path && a.search)) throw new Error('Usage: --repo <local-path> (--path <relative> --start 1 --end 80 | --search <literal>)');
 const root=fs.realpathSync(path.resolve(a.repo));
 if (a.path) {
   const file=relativeSafe(root,a.path);
   const lines=readTextLimited(file,512*1024).split(/\r?\n/);
   const count=lines.length-(lines.at(-1)===''?1:0);
   const start=asInt(a.start,1,1,Math.max(count,1));
   const end=asInt(a.end,Math.min(start+79,count),start,Math.min(start+299,Math.max(count,1)));
   console.log(`# ${a.path} (lines ${start}-${end}; total ${count})`);
   for (let i=start;i<=end;i++) console.log(`${String(i).padStart(5)} | ${lines[i-1]}`);
   return;
 }
 if (a.search.length>150) throw new Error('Search term too long');
 const maxMatches=asInt(a['max-matches'],40,1,200);
 const query=a.search.toLowerCase();
 let matched=0, inspected=0, skipped=0;
 for (const file of walkFiles(root,16)) {
   if (matched >= maxMatches || inspected >= 2000) break;
   if (binaryLike(file.name)) continue;
   inspected++;
   try {
     const lines=readTextLimited(file.full,256*1024).split(/\r?\n/);
     for (let i=0;i<lines.length && matched<maxMatches;i++) {
       if (lines[i].toLowerCase().includes(query)) {
         const short=lines[i].length>300 ? lines[i].slice(0,300)+'…' : lines[i];
         console.log(`${file.relative}:${i+1}: ${short}`);
         matched++;
       }
     }
   } catch { skipped++; }
 }
 console.error(`[inspect-source] ${matched} matches; ${inspected} files attempted; ${skipped} skipped; limits apply`);
}
try { main(); } catch(e) {console.error(`[inspect-source] ${e.message}`); process.exitCode=1;}
