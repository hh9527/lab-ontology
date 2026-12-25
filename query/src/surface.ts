import type {Node} from './syntax.ts';
import type {InputOrigin,SourceOffsets} from './source.ts';
import type {ExternalData} from './compiler.ts';
import type {SurfaceExternal} from './model.ts';

// Version 1 grammar dispatch only. Never retry a rejected model request as an intent.
const scalarNames=new Set(['String','Int','Float','Bool']);
const nav=(n:Node)=>n?.k==='nav'&&n.base.k==='ref'&&n.base.path.length===1;
const member=(n:Node)=>n.k==='ref'&&n.path.length===2;
const bucket=(n:Node)=>n.k==='call'&&n.name==='time_bucket'&&n.args.length===2&&member(n.args[0])&&n.args[1].k==='ref';
const identity=(n:Node)=>n.k==='ref'&&n.path.length===1||n.k==='call'&&['allow_none','deny_none'].includes(n.name)&&n.args.length===1&&n.args[0].k==='ref'&&n.args[0].path.length===1;
function predicate(n:Node):boolean {
 if(n.k==='ref')return n.path.length===1||n.path.length===2;
 if(n.k==='literal')return scalarNames.has(n.literal);
 if(n.k==='call'&&['unwrap_or','deny_none','allow_none'].includes(n.name))return n.args.every(predicate);
 if(n.k==='call'&&n.name==='in_range')return n.args.length===2&&member(n.args[0])&&n.args[1].k==='ref'&&n.args[1].path.length===1;
 if(n.k==='call'&&/^[A-Z]/.test(n.name)&&n.args.length===1){
  const arg=n.args[0],literal=arg.k==='unary'&&arg.op==='-'?arg.value:arg;
  return literal.k==='literal'&&['Int','Float'].includes(literal.literal);
 }
 if(n.k==='binary')return ['==','!=','<','>','<=','>=','&&','||'].includes(n.op)&&predicate(n.left)&&predicate(n.right);
 return n.k==='call'&&n.name==='exists'&&n.args.length===2&&n.args[0].k==='bind'&&nav(n.args[0].value)&&predicate(n.args[1]);
}
function bounded(steps:Node[]){
 let i=0;
 const order=steps[i++];
 if(order?.name!=='order_by'||!order.args.length||!order.args.every((t:Node)=>t.k==='call'&&['asc','desc'].includes(t.name)&&t.args.length===1&&t.args[0].k==='projection'&&t.args[0].path.length===1))return false;
 const limit=steps[i++];
 if(limit?.name==='fit_to_view')return !limit.args.length&&i===steps.length;
 if(limit?.name!=='top'||limit.args.length!==1||limit.args[0].k!=='literal'||limit.args[0].literal!=='Int')return false;
 return i===steps.length||i+1===steps.length&&['into_one','into_opt'].includes(steps[i].name)&&!steps[i].args.length;
}

export function surfaceGrammar(query:Node,relation?:string,intermediate=false):boolean {
 const {start,steps}=query;
 if(query.bindings.length)return false;
 if(start.k==='ref')return !!relation&&start.path.length===1&&start.path[0]===relation&&
  (bounded(steps)||steps.length===1&&steps[0].name==='count'&&!steps[0].args.length);
 if(start.k!=='call')return false;
 if(start.name==='from_union!'){
  if(start.args.length!==2||start.args[0].k!=='ref'||start.args[0].traits?.some((t:Node)=>t.optional))return false;
 }else if(start.name!=='from'||start.args.length!==1)return false;
 const root=start.args.at(-1);
 if(root.k!=='bind'||root.value.k!=='ref'||root.value.path.length!==1||!root.value.path[0].includes('::'))return false;
 let i=0;
 while(i<steps.length){
  const step=steps[i];
  if(step.k!=='call'||step.args.length!==1)break;
  const arg=step.args[0];
  if(step.name==='filter'&&predicate(arg)){i++;continue;}
  if(step.name==='connect'&&arg.k==='bind'){
   const p=arg.value;
   if(p.k==='call'&&['allow_none','deny_none'].includes(p.name)&&p.args.length===1&&nav(p.args[0])){i++;continue;}
  }
  break;
 }
 if(relation){
  const test=steps[i++]?.args?.[0];
  if(steps[i-1]?.name!=='filter'||test?.name!=='exists'||test.args.length!==2||!test.args.every(member)||test.args[1].path[0]!==relation)return false;
  if(!['project','count'].includes(steps[i]?.name))return false;
 }
 const grouped=steps[i]?.name==='group_by';
 if(steps[i]?.name==='count')return !intermediate&&i+1===steps.length&&!steps[i].args.length;
 if(grouped){
  const group=steps[i++],keys=group.args[0];
  if(group.args.length!==1||!(identity(keys)||keys.k==='object'&&keys.fields.every((f:Node)=>member(f.value)||bucket(f.value)||identity(f.value))))return false;
 }
 function selection(n:Node){
  if(member(n))return true;
  if(!grouped)return false;
  if(n.k==='projection')return n.path.length===1;
  return n.k==='call'&&['count','count_distinct','min','max','avg','sum'].includes(n.name)&&n.args.every((arg:Node)=>member(arg)||bucket(arg));
 }
 const project=steps[i++];
 if(project?.name!=='project'||project.args.length!==1||project.args[0].k!=='object'||
    !project.args[0].fields.every((f:Node)=>selection(f.value)))return false;
 if(intermediate)return i===steps.length||i+1===steps.length&&steps[i].name==='distinct'&&!steps[i].args.length;
 if(grouped&&i+1===steps.length&&['into_one','into_opt'].includes(steps[i].name))return !steps[i].args.length;
 if(i+1===steps.length&&steps[i].name==='count_distinct')return steps[i].args.length===1&&steps[i].args[0].k==='projection';
 return bounded(steps.slice(i));
}

export function surfaceInput(ast:Node,bindings:ReadonlyMap<string,ExternalData>,offsets:SourceOffsets){
 const origins:InputOrigin[]=[],refs:Node[]=[],externals=new Map<string,SurfaceExternal>();
 let supported=true;
 function walk(value:unknown,path:(string|number)[]){
  if(!value||typeof value!=='object')return;
  if(Array.isArray(value)){value.forEach((child,index)=>walk(child,[...path,index]));return;}
  const n=value as Node;
  const span=offsets.toBytes(n.sourceStart??n.at,n.end??n.keyEnd??n.at);
  if(span)origins.push({path,span});
  if(n.k==='ref'){
   refs.push(n);
   const name=n.path[0],binding=bindings.get(name);
   if(binding&&n.path.length===1){
    const nullable=binding.type.kind==='option',type=nullable?binding.type.inner!:binding.type;
    if(type.kind==='range'&&type.name==='TimeRange')externals.set(name,{name,logical:type.name,nullable});
    else if(type.kind!=='scalar'||!type.name||!scalarNames.has(type.name))supported=false;
    else externals.set(name,{name,logical:type.name,nullable});
   }
  }
  for(const [key,child] of Object.entries(n))walk(child,[...path,key]);
 }
 walk(ast,['input','ast']);
 return supported?{environment:[...externals.values()],refs,origins}:undefined;
}
