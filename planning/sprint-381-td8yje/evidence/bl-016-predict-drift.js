// Sprint 381 BL-016: predicts the TOOL_NAMESPACE_SYNC drift for a registry export (one JSON row per line:
// {id, ...data without schemas}), using the compiled resolver and driftOf. Run after npm run build:
//   node bl-016-predict-drift.js <repo root> <rows.jsonl> <out drift.jsonl>
const fs=require('fs'),path=require('path'),yaml=require(require.resolve('js-yaml',{paths:[process.argv[2]]}));
const root=process.argv[2];
const {loadToolNamespaces}=require(path.join(root,'dist/src/common/tool-namespaces/load.js'));
const {driftOf}=require(path.join(root,'dist/src/apps/tool-orchestrator-service/modules/registry/namespace-sync.js'));
const arch=yaml.load(fs.readFileSync(path.join(root,'architecture.yaml'),'utf8'));
const l=loadToolNamespaces(arch); if(l.status!=='ok'){console.error(l.status,l.issues);process.exit(1)}
const rows=fs.readFileSync(process.argv[3],'utf8').trim().split('\n').map(x=>JSON.parse(x));
const out=[];for(const r of rows){if(!r.id&&r.data)Object.assign(r,r.data);const d=driftOf(l.resolver,r);if(d)out.push(d)}
console.log(JSON.stringify({checked:rows.length,drifted:out.length,manual:out.filter(d=>d.manual).length}));
fs.writeFileSync(process.argv[4],out.map(d=>JSON.stringify(d)).join('\n')+'\n');
const tally={};for(const d of out){const k=d.actual.namespaces.join(',')+' -> '+d.expected.namespaces.join(',');tally[k]=(tally[k]||0)+1}
Object.entries(tally).sort((a,b)=>b[1]-a[1]).forEach(([k,v])=>console.log(v,k));
