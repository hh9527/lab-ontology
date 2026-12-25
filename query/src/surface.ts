import type {Node} from './syntax.ts';
import type {InputOrigin,SourceOffsets} from './source.ts';
import type {ExternalData} from './compiler.ts';
import type {SurfaceExternal} from './model.ts';

export function referencesIn(value:unknown,visit:(node:Node)=>void){
 if(!value||typeof value!=='object')return;
 if(Array.isArray(value)){for(const child of value)referencesIn(child,visit);return;}
 const node=value as Node;
 if(node.k==='ref'||node.k==='call')visit(node);
 for(const [key,child] of Object.entries(node))if(key!=='resolvedType')referencesIn(child,visit);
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
   if(n.k==='call')origins.push({path:[...path,'name'],span});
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
 outputs:string[],conversions:{name:string;kind:string}[]=[],projections:{name:string;source:string;member:string;optional:boolean}[]=[],
 visibility:{name:string;first:number}[]=[]){
 const environment=new Map<string,SurfaceExternal>(),origins:InputOrigin[]=[];
 const queries=declarations.filter(d=>d.value?.k==='query').map(({name,value:ast},index)=>{
  const input=surfaceInput(ast,bindings,offsets);
  for(const entry of input.environment)environment.set(entry.name,entry);
  for(const origin of input.origins)origins.push({...origin,path:['input','queries',index,...origin.path.slice(1)]});
  return {name,ast};
 });
 return {program:{queries,environment:[...environment.values()],outputs,conversions,projections,visibility},origins};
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
