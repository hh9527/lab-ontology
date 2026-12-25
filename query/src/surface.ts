import type {Node} from './syntax.ts';
import type {InputOrigin,SourceOffsets} from './source.ts';
import type {ExternalData} from './compiler.ts';
import type {ModelCheckPort,SurfaceDisplay,SurfaceExternal} from './model.ts';

// Multiple callers share the same source node. Keep their diagnostic labels separate.
export const sharedSources=new WeakSet<Node>();

// Package references to earlier query declarations without resolving query-local
// names or constructing semantic plans. The model owns all query operators.
export function composeRemotePlans(declarations:Node[],model?:ModelCheckPort):Node[]{
 const sources=new Map<string,Node>();
 const consumed=new Set<Node>(),materialized=new Set<Node>();
 const pending:{d:Node;candidates:Set<Node>}[]=[];
 const seen=new Set<string>();
 function visit(value:unknown,ref:(node:Node)=>void){
  if(!value||typeof value!=='object')return;
  if('k' in value&&value.k==='ref'){ref(value as Node);return;}
  for(const child of Object.values(value))visit(child,ref);
 }
 for(const d of declarations){
  const query=d.value?.k==='query';
  const candidates=new Set<Node>();
  visit(d.value,n=>{
   const source=sources.get(n.path[0]);
   if(source)candidates.add(source);
  });
  if(query&&candidates.size&&model?.queryInputs){
   pending.push({d,candidates});
  }else for(const source of candidates)materialized.add(source);
  if(seen.has(d.name)){
   const previous=sources.get(d.name);
   if(previous)materialized.add(previous);
   continue;
  }
  seen.add(d.name);
  if(!query||d.declarationKind!=='data'||d.annotation)continue;
  sources.set(d.name,d);
 }
 if(!pending.length)return declarations;
 const results=model!.queryInputs!(pending.map(({d,candidates})=>({ast:d.value,
  candidates:[...candidates].map(({name,value})=>({name,terminal:value.steps.at(-1)?.name??''}))})));
 if(results.length!==pending.length)throw Error('Invalid model dependency batch length');
 // Attach earlier relations in declaration order after resolving all lexical scopes.
 for(const [index,{d,candidates}] of pending.entries()){
  const inputs=new Set<Node>();
  const [names,values]=results[index];
  for(const name of values){
   const source=sources.get(name);
   if(!source||!candidates.has(source))throw Error('Invalid model value dependency '+name);
   materialized.add(source);
  }
  for(const name of names){
   const source=sources.get(name);
   if(!source||!candidates.has(source)||inputs.has(source))throw Error('Invalid model relation dependency '+name);
   inputs.add(source);
  }
  if(inputs.size){
   for(const input of inputs){
    if(consumed.has(input))sharedSources.add(input.value);
    consumed.add(input);
   }
   d.value={...d.value,relations:[...inputs].map(({name,value})=>({name,ast:value}))};
  }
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
  if(span){
   origins.push({path,span});
   // The tag retains the enclosing source range when Telora rebuilds a record.
   if(n.k==='nav'){
    const role=offsets.toBytes(n.roleAt,n.roleAt+n.role.length);
    if(role)origins.push({path:[...path,'role'],span:role});
   }
   if(n.k==='field'){
    const key=offsets.toBytes(n.at,n.keyEnd);
    if(key)origins.push({path:[...path,'name'],span:key});
   }
   if(typeof n.k==='string')origins.push({path:[...path,'k'],span});
  }
  if(n.k==='ref'){
   refs.push(n);
   const name=n.path.join('.'),binding=bindings.get(n.path[0]);
   let selected=binding?.type;
   for(const member of n.path.slice(1))selected=selected?.kind==='schema'?selected.fields?.[member]:undefined;
   if(selected){
    const nullable=selected.kind==='option',type=nullable?selected.inner!:selected;
    externals.set(name,{name,logical:type.modelLogical??type.name??type.kind,nullable});
   }
  }
  for(const [key,child] of Object.entries(n))walk(child,[...path,key]);
 }
 walk(ast,['input','ast']);
 return {environment:[...externals.values()],refs,origins};
}

// One syntax tree per declaration. Do not attach upstream ASTs or select
// relation edges here. Source locations are relative to the program envelope.
export function programInput(declarations:readonly Node[],bindings:ReadonlyMap<string,ExternalData>,offsets:SourceOffsets,
 outputs:string[],displays:{name:string;display:SurfaceDisplay}[]){
 const environment=new Map<string,SurfaceExternal>(),origins:InputOrigin[]=[];
 const queries=declarations.filter(d=>d.value?.k==='query').map(({name,value:ast},index)=>{
  const input=surfaceInput(ast,bindings,offsets);
  for(const entry of input.environment)environment.set(entry.name,entry);
  for(const origin of input.origins)origins.push({...origin,path:['input','queries',index,...origin.path.slice(1)]});
  return {name,ast};
 });
 return {program:{queries,environment:[...environment.values()],outputs,displays},origins};
}

// Catalogue hints for an incomplete source member. This does not produce a plan
// or a proof. Only the model decides which selected union fields are available.
export function sourceMemberHints(ast:Node,aliasAt:number,model:import('./model.ts').ModelCheckPort,format:(type:import('./compiler.ts').Type)=>string){
 const source=ast.start;
 if(source?.k!=='call')return [];
 const binding=source.args.at(-1);
 if(binding?.k!=='bind'||binding.nameAt!==aliasAt)return [];
 if(source.name==='from'){
  const table=model.datasets[binding.value.path?.[0]];
  return Object.entries(table?.members??{}).map(([label,m])=>({label,detail:format(m.type)}));
 }
 if(source.name!=='from_union!'||!model.unionFields)return [];
 const [row]=source.args,selection=binding.value;
 const datasets=selection.k==='array'?selection.items.map((item:Node)=>item.path[0]):undefined;
 const owners=[...(model.abstractDatasetUnions?.values()??[])].filter(u=>u.rowType===row.path[0]&&
  (datasets?datasets.every((name:string)=>u.datasets.includes(model.datasets[name]?.id)):u.id===selection.path[0]||u.all===selection.path[0]));
 if(owners.length!==1)return [];
 const traits=(optional:boolean)=>row.traits.filter((t:Node)=>!!t.optional===optional).map((t:Node)=>t.path[0]);
 const {fields}=model.unionFields({id:owners[0].id,datasets,traits:traits(false),optionalTraits:traits(true)});
 const target=model.castTargets?.get(row.path[0]);
 return [...fields].map(([label,nullable])=>{
  const type=[...target?.dimensions??[],...target?.measures??[]].find(m=>m.name===label)?.type_name;
  const base=type?.replace(/^Option\((.*)\)$/,'$1');
  return {label,detail:base&&nullable!==null?nullable?`Option(${base})`:base:type};
 });
}
