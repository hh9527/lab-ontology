import type {Node} from './syntax.ts';
import type {InputOrigin,SourceOffsets} from './source.ts';
import type {ExternalData} from './compiler.ts';
import type {SurfaceExternal} from './model.ts';

// Package references to earlier query declarations without resolving query-local
// names or constructing semantic plans. The model owns all query operators.
export function composeRemotePlans(declarations:Node[]):Node[]{
 const sources=new Map<string,Node>();
 const consumed=new Set<Node>(),materialized=new Set<Node>();
 const seen=new Set<string>();
 function visit(value:unknown,ref:(node:Node)=>void){
  if(!value||typeof value!=='object')return;
  if('k' in value&&value.k==='ref'){ref(value as Node);return;}
  for(const child of Object.values(value))visit(child,ref);
 }
 for(const d of declarations){
  const query=d.value?.k==='query';
  const inputs=new Set<Node>();
  visit(d.value,n=>{
   const source=sources.get(n.path[0]);
   if(!source)return;
   if(!query||typeof n.path[1]==='number'||['total_count','fetched_count','has_boundary_tie'].includes(n.path[1]))materialized.add(source);
   else inputs.add(source);
  });
  if(inputs.size){
   for(const input of inputs)consumed.add(input);
   d.value={...d.value,relations:[...inputs].map(({name,value})=>({name,ast:value}))};
  }
  if(seen.has(d.name)){
   const previous=sources.get(d.name);
   if(previous)materialized.add(previous);
   continue;
  }
  seen.add(d.name);
  if(!query||d.declarationKind!=='data'||d.annotation)continue;
  if(!['into_opt','into_one','fit_to_view','count','count_distinct','pivot'].includes(d.value.steps.at(-1)?.name))sources.set(d.name,d);
 }
 return declarations.filter(d=>!consumed.has(d)||materialized.has(d));
}

export function surfaceInput(ast:Node,bindings:ReadonlyMap<string,ExternalData>,offsets:SourceOffsets){
 const origins:InputOrigin[]=[],refs:Node[]=[],externals=new Map<string,SurfaceExternal>();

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
    externals.set(name,{name,logical:type.modelLogical??type.name??type.kind,nullable});
   }
  }
  for(const [key,child] of Object.entries(n))walk(child,[...path,key]);
 }
 walk(ast,['input','ast']);
 return {environment:[...externals.values()],refs,origins};
}
