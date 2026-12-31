import {surfaceInput,programInput,referencesIn} from './surface.ts';
import {checkDisplay} from './display.ts';
import {windowFunctions} from './windows.ts';
import {parseQuery} from './parser.ts';
import {isCalendarPart,calendarTypes,calendarFunctions} from './calendar.ts';
import {SourceOffsets} from './source.ts';
import {sharedTypes,semantic,timeType} from './shared-types.ts';
import {scaleDuration} from './time-values.ts';
import {DiagnosticFailure,UpstreamTypeUnavailable,modelErrorText,type WarnReporter} from './diagnostics.ts';
import {storage,ModelCheckFailure,normalizeModelDiagnostic,renderModelDiagnosticSuggestion,type ModelDiagnostic} from './model.ts';
import type {ModelCheckPort as ModelPort,CheckedIntent,ResultKind,Display} from './model.ts';
import {Fault,type FaultDetails,type Node} from './syntax.ts';
import {MAX_PIVOT_COLUMNS,MAX_PIVOT_TABLE_COLUMNS,presentationLimit,MAX_RESULT_ROWS,type ResultContract} from './plan.ts';
import {primaryCodecs} from './primary-codecs.ts';
export type QueryEvidence=Readonly<Pick<CheckedIntent,'ordering'|'boundaryTie'|'columns'|'minRows'|'maxRows'|'keyColumns'|'pivot'|'pivotIndexBound'|'pivotColumnBound'|'viewport'|'resultKind'> & {
 contractId:string;inputDigest:string;
}>;
function freezeEvidence<T>(value:T):T {
 if(value&&typeof value==='object'){
  for(const child of Object.values(value))freezeEvidence(child);
  Object.freeze(value);
 }
 return value;
}
function refined(base:Type,shape:CheckedIntent):Type {
 const {receipt:{contractId,inputDigest},ordering,boundaryTie,columns,minRows,maxRows,keyColumns,pivot,pivotIndexBound,pivotColumnBound,viewport,resultKind}=shape;
 const evidence=freezeEvidence(structuredClone({contractId,inputDigest,ordering,boundaryTie,columns,minRows,maxRows,keyColumns,pivot,pivotIndexBound,pivotColumnBound,viewport,resultKind}));
 return Object.freeze({...base,evidence});
}
/** Materialize an already proved query for the runtime without invoking a checker. */
export function bindQueryResult(ast:Node,parameters:Node[],shape:CheckedIntent):Binding {
  const {element,resultKind,viewport,container,pivot:axes}=shape;
  const fields=element.fields!,business=viewport?.business_pivot,ordering=shape.ordering??[];
  const type=refined(axes?{kind:'pivot',inner:element,fields:{index:fields[axes.index],key:fields[axes.columns],value:fields[axes.values]}}:resultKind==='into_scalar'?scalar('Int'):resultKind==='into_one'?element:resultKind==='into_opt'?optional(element):{kind:container,inner:element},shape);
  return {type,kind:'model',ast:{k:'query',at:ast.at,end:ast.end,owner:ast.owner},parameters,
   viewPriority:!!business,businessSeriesLimit:business?.rank_columns?business.max_columns:undefined,
   modelPlan:shape.plan,resultKind,pivot:axes,viewport,includeTotal:!!viewport,hasBoundaryTie:!!shape.boundaryTie,
   sortHeader:ordering[0],
   result:{element,container:resultKind==='into_opt'?'option':container,minRows:shape.minRows,maxRows:shape.maxRows,
    keyColumns:shape.keyColumns,ordering:[...ordering]}};
}
export type Type={readonly evidence?:QueryEvidence;kind:string;name?:string;modelLogical?:string;wireStorage?:string;displayName?:string;semantic?:string;conversionUnit?:{quantity:string;scale:number};measure?:{metric:string;quant:string};presentation?:{multiplier:number;suffix:string;precision?:number};meanResult?:Type;inner?:Type;fields?:Record<string,Type>;input?:Type;output?:Type;codec?:import('./model.ts').ValueCodec};
export type Binding={sortHeader?:{key:string;direction:string};resultKind?:ResultKind;pivotAt?:number;businessSeriesLimit?:number;viewPriority?:boolean;internal?:boolean;type:Type;ast:Node;kind:string;modelPlan?:unknown;pivot?:import('./model.ts').PivotOptions;viewport?:import('./model.ts').ViewportContract;includeTotal?:boolean;hasBoundaryTie?:boolean;parameters?:Node[];result?:ResultContract};
export type CheckedReference={at:number;path:string[];type:Type;rootType:Type;symbol?:string};
export const scalar=(name:string):Type=>sharedTypes[name]??{kind:'scalar',name,codec:primaryCodecs[name]};
export const builtinTypes:Readonly<Record<string,Type>>=Object.freeze(Object.fromEntries([
 ...['Int','Float','String','Bool',...Object.keys(sharedTypes)].map(n=>[n,scalar(n)] as const),...Object.entries(calendarTypes)
]));
export const optional=(t:Type):Type=>t.kind==='option'?t:{kind:'option',inner:t};
export const present=(t:Type):Type=>t.kind==='option'?t.inner!:t;
const numeric=(type:Type):boolean=>{let t=present(type);if(t.codec?.variants||t.name?.startsWith('Reference('))return false;while(t.kind==='nominal')t=t.inner!;return t.name==='Int'||t.name==='Float';};
export function show(t:Type):string{if(t.kind==='pivot')return 'Pivot('+['index','key','value'].map(key=>show(t.fields![key])).join(', ')+')';if(t.kind==='schema')return 'Schema({'+Object.entries(t.fields!).map(([n,t])=>n+': '+show(t)).join(', ')+'})';if(t.kind==='array')return 'Array('+(t.inner?show(t.inner):'?')+')';if(['option','table','viewport'].includes(t.kind))return (t.kind==='option'?'Option':t.kind==='viewport'?'Viewport':'Table')+'('+show(t.inner!)+')';return t.displayName??t.name??t.kind;}
export const same=(a:Type,b:Type):boolean=>a.kind===b.kind&&((a.kind==='schema'||a.kind==='pivot')?Object.keys(a.fields!).length===Object.keys(b.fields!).length&&Object.entries(a.fields!).every(([k,t])=>!!b.fields![k]&&same(t,b.fields![k])):a.kind==='option'||a.kind==='table'||a.kind==='viewport'?same(a.inner!,b.inner!):a.name===b.name);
export const err=(n:Node,message:string,details:FaultDetails={}):never=>{throw new Fault(message,n.at,{...(n.k==='call'?{expression:expressionHint(n)}:{}),...details});};
export function projectionType(input:Type,path:readonly string[]):Type {
 let current=input,shortCircuit=false;
 for(const segment of path){
  const unwrap=segment.endsWith('?'),key=unwrap?segment.slice(0,-1):segment;
  if(!['schema','range'].includes(current.kind))throw Error('Cannot project '+key+' on '+show(current)+'; prepare optional or computed values before selecting a field');
  if(!Object.hasOwn(current.fields!,key))throw Error('Unknown field '+key+' in $.'+path.join('.')+'; examples: '+Object.keys(current.fields!).slice(0,8).join(', '));
  current=current.fields![key];
  if(unwrap){if(current.kind!=='option')throw Error('? requires Option(T) at $.'+path.join('.'));current=current.inner!;shortCircuit=true;}
 }
 return shortCircuit?optional(current):current;
}
export function checkedProjection(n:Node,input:Type):Type {try{const output=projectionType(input,n.path);n.checkedType={kind:'projection',input,output};return output;}catch(error){return err(n,(error as Error).message);}}

export function expressionHint(n:Node):string|undefined {
 if(n.k==='current')return '$';
 if(n.k==='nav'){const b=expressionHint(n.base);return b?b+'->'+n.role:undefined;}
 if(n.k==='bind'){const v=expressionHint(n.value);return v?v+' as '+(n.displayName??n.name):undefined;}
 if(n.k==='ref')return (n.displayPath??n.path).map((key:string|number,i:number)=>typeof key==='number'?'['+key+']':(i?'.':'')+key).join('');
 if(n.k==='literal')return n.value===null?'None':typeof n.value==='boolean'?n.value?'True':'False':JSON.stringify(n.value);
 if(n.k==='binary'){const a=expressionHint(n.left),b=expressionHint(n.right);return a&&b?'('+a+' '+n.op+' '+b+')':undefined;}
 if(n.k==='call'){const args=n.args.map(expressionHint);return args.every((a:unknown)=>a!==undefined)?['unwrap_or','or'].includes(n.name)&&args.length===2?args[0]+' |> '+n.name+'('+args[1]+')':n.name+'('+args.join(', ')+')':undefined;}
 return undefined;
}
export const bool=(n:Node,t:Type)=>{
 if(t.kind==='scalar'&&t.name==='Bool')return;
 const nullable=t.kind==='option'&&t.inner?.name==='Bool',hint=expressionHint(n);
 err(n,'Predicate requires Bool; got '+show(t),nullable?{code:'nullable-predicate',reason:'可空比较或计算可能返回空值，条件需要明确的 True 或 False',suggestion:'仅当空值应表示不满足时，使用 '+(hint?'('+hint+') |> unwrap_or(False)':'unwrap_or 为该条件指定 False 默认值')+'；若空值应让条件成立，可选择 True 或单独表达空值条件'}:{code:'predicate-type',reason:'条件必须是 Bool；数值、文本和可选行没有隐式真假转换',suggestion:'数值或文本请显式比较；可空值使用 is_some/is_none；可选行在 tree! 中使用 if let Some 解构'});
};
export const compatible=(a:Type,b:Type):boolean=>same(a,b)||a.kind==='option'&&(b.name==='None'||compatible(a.inner!,b))||a.name==='Float'&&b.name==='Int';
function newtypeConstructor(target:Type,input:Type):string|undefined {
 if(target.kind==='nominal'&&!target.codec?.variants&&target.inner&&
  !target.displayName?.startsWith('Reference(')&&compatible(target.inner,input))return show(target);
}
const sameQuantityFamily=(a:Type,b:Type):boolean=>!!a.conversionUnit&&!!b.conversionUnit&&a.conversionUnit.quantity===b.conversionUnit.quantity;
const metricsCompatible=(a:Type,b:Type):boolean=>!a.measure||!b.measure||a.measure.metric===b.measure.metric&&a.measure.quant===b.measure.quant;
function comparableTypes(left:Type,right:Type,op:string,model?:ModelPort):boolean {
 if(sameQuantityFamily(left,right))return true;
 if(!metricsCompatible(left,right))return false;
 if(op==='=='||op==='!='){
  if(comparesReferenceAndIdentity(left,right)||comparesReferenceAndIdentity(right,left))return true;
  const target=(type:Type)=>type.modelLogical?.replace(/^Reference\(([^()]+)\)$/,'$1');
  const a=target(left),b=target(right);
  if(model?.identityLifts?.some(({concrete,abstract_type})=>
   concrete===a&&abstract_type===b||concrete===b&&abstract_type===a))return true;
 }
 return same(left,right)||[left,right].every(type=>type.kind==='scalar'&&['Int','Float'].includes(type.name??''));
}
function comparesReferenceAndIdentity(left:Type,right:Type):boolean {
 const reference=present(left).displayName??'';
 return reference==='Reference('+show(present(right))+')';
}
function comparisonSuggestion(left:Type,right:Type):string {
 if(comparesReferenceAndIdentity(left,right)||comparesReferenceAndIdentity(right,left))return '用 dari_kg_routes 查找实体关系，再用 connect(Relation) 关联';
 const enumeration=[present(left),present(right)].find(type=>type.codec?.variants);
 if(enumeration)return '使用 '+show(enumeration)+'::Variant 形式的已发布成员，或引用同类型的值';
 const targetLeft=newtypeConstructor(present(left),present(right));
 const constructor=targetLeft??newtypeConstructor(present(right),present(left));
 if(constructor){
  const side=targetLeft?'右':'左';
  return present(targetLeft?left:right).conversionUnit
   ?'将'+side+'侧的数值按实际单位构造为 '+constructor+'(...)，核对两侧的单位和刻度'
   :'用 '+constructor+'(...) 显式构造'+side+'侧的比较值';
 }
 return '比较同一业务类型的值；时间表示不同则先显式转换到同一时间类型';
}

export function mismatchDetails(wanted:Type,got:Type):FaultDetails {return got.kind==='option'&&same(wanted,got.inner!)?{code:'nullable-value',reason:'需要非空值，但表达式可能为空',suggestion:'若有业务默认值，用 unwrap_or；若来自表字段且允许丢弃空值行，在 project 的字段最外层使用 deny_none'}:{code:'type-mismatch',reason:'期望类型与表达式的业务类型或容器形态不一致',suggestion:'保留业务类型约束，核对输入契约和投影；不要只按底层存储类型强行转换'};}
export type ExternalData = Pick<Binding,'type'|'result'|'internal'|'pivot'|'hasBoundaryTie'> & {
 value?:unknown; alias?:string; literalRows?:number;
};
type Functions=Record<string,{check(args:Type[],constants:unknown[]):Type}>;
export type Environment={
 types:ReadonlyMap<string,Type>; bindings:ReadonlyMap<string,ExternalData>;
 failed:ReadonlySet<string>;
};
export function createExpressions(model:ModelPort|undefined,environment:Environment,
 references:CheckedReference[],finding:(error:unknown)=>void,
 checkBoundRow:(site:Node,name:string,kind:'into_one'|'into_opt')=>Type|undefined,
 configObject:(n:Node)=>Node=n=>n,functions:Functions=windowFunctions){
 const p={types:environment.types,get bindings(){return environment.bindings;},references,host:{functions}};
 const failed=environment.failed;
 function calculation(n:Node,t:Type,operation:string){const policy=present(t).codec?.operations;if(policy&&!policy.includes(operation))err(n,show(t)+' does not allow '+operation+'; allowed calculations: '+policy.join(', '),{code:'business-operation',reason:'业务类型只允许其契约发布的计算，物理数值表示相同不代表算子可互换',suggestion:'使用该类型允许的计算；若是不同指标的并列展示，保留各自类型并使用宽表多序列，不剥离类型来绕过限制'});}
 function ordering(n:Node,t:Type){const codec=present(t).codec;if(codec?.variants&&!codec.order?.length)err(n,show(t)+' has no declared business ordering',{code:'business-ordering',reason:'语义分类投影不继承原始字符串或整数的排序能力',suggestion:'选择 raw 字段排序，或由模型通过独立的业务排序 property 声明次序'});calculation(n,t,'Compare');}
 function settle<T,R>(items:T[],work:(item:T)=>R):R[]{let invalid=false;const result:R[]=[];for(const item of items){try{result.push(work(item));}catch(error){finding(error);invalid=true;}}if(invalid)throw new UpstreamTypeUnavailable();return result;}
 function type(n:Node):Type{
  if(n.k==='schema'){const fields:Record<string,Type>=Object.create(null);settle(n.fields,(f:Node)=>{if(Object.hasOwn(fields,f.name))err(f,'Duplicate schema field '+f.name);const t=type(f.value);if(!['scalar','nominal'].includes(present(t).kind))err(f,'Schema fields require logical scalars, optionally nullable; got '+show(t));fields[f.name]=t;});return{kind:'schema',fields};}
  if(n.k==='intersect'){const a=type(n.left),b=type(n.right);if(a.kind!=='schema'||b.kind!=='schema')err(n,'& requires two Schema types');const fields={...a.fields};for(const [name,t]of Object.entries(b.fields!)){if(fields[name]&&!same(fields[name],t))err(n,'Schema conflict '+name+': '+show(fields[name])+' vs '+show(t));fields[name]=t;}return{kind:'schema',fields};}
  if(n.name==='Option'){const inner=type(n.inner);if(!['scalar','nominal','schema'].includes(inner.kind))err(n,'Option requires a logical scalar or Schema');return {kind:'option',inner};}
  if(n.name==='Table'){const inner=type(n.inner);if(inner.kind!=='schema')err(n,'Table requires Schema rows');return{kind:'table',inner};}
  if(n.name==='struct'){const inner=type(n.inner);if(inner.kind!=='scalar')err(n,'newtype requires scalar storage');return{kind:'nominal',inner};}
  if(n.inner)err(n,'Unsupported type constructor '+n.name);
  if(failed.has(n.name))throw new UpstreamTypeUnavailable();
  if(['EpochMillis','DateTimeUtc','DateTimeTz','Rfc3339'].includes(n.name))err(n,n.name+' has been unified into Instant; write Instant instead',{code:'time-semantics'});
  const t=p.types.get(n.name);if(!t)err(n,'Unknown type '+n.name);return t!;
 }
 function variant(n:Node):{type:Type;name:string}|undefined{
  if(n.k!=='ref'||n.path.length!==1)return;
  const parts=n.path[0].split('::'),name=parts.pop()!,t=p.types.get(parts.join('::'));
  if(!t?.codec?.variants)return;
  if(!t.codec.variants.includes(name))err(n,'Unknown enum variant '+name+' on '+show(t)+'; available: '+t.codec.variants.join(', '),{code:'enum-member',reason:'封闭枚举成员必须来自发布的类型定义',suggestion:'使用列出的精确 Type::Variant 符号，保留大小写；不要改成字符串或构造不存在的成员'});
  return {type:t,name};
 }
 function bucketUnit(node:Node):import('./model.ts').BucketUnit {
  const unit=variant(node);
  if(!unit || (unit.type.name!=='BucketUnit' && unit.type.name!=='CalendarUnit'))
   return err(node,'Expected a static BucketUnit variant');
  return unit.name as import('./model.ts').BucketUnit;
 }
 function assign(n:Node,wanted:Type,env:Record<string,Type>={}){const got=infer(n,env);if(!compatible(wanted,got))err(n,'Expected '+show(wanted)+'; got '+show(got),mismatchDetails(wanted,got));}
 function conversionTarget(n:Node):Type {
  const target=n.args[1];
  const type=target?.k==='ref'&&target.path.length===1?p.types.get(target.path[0]):undefined;
  const qTypes=model?.quantityTypes??sharedTypes;
  const isQuant=!!type?.name&&Object.hasOwn(qTypes,type.name);
  if(n.args.length!==2||(!type?.modelLogical&&!isQuant)||!type?.conversionUnit||storage(type).type!=='Float')
   return err(n,'convert! requires a model type that permits conversion to a floating-point quantity');
  return type;
 }
 function checkConversion(n:Node,input:Type,target:Type):Type {
  const source=present(input), unit=source.conversionUnit;
  if(!unit||unit.quantity!==target.conversionUnit!.quantity||!['Int','Float'].includes(storage(source).type))
   return err(n,'Cannot convert '+show(input)+' to '+show(target)+': the model must permit conversion within the same quantity');
  const factor=unit.scale/target.conversionUnit!.scale;
  if(!Number.isFinite(factor)||factor<=0)return err(n,'convert! requires a positive finite conversion factor');
  n.conversionFactor=factor;
  const result=input.kind==='option'?optional(target):target;
  return source.measure&&target.name?{...result,inner:result.kind==='option'?{...result.inner!,measure:{metric:source.measure.metric,quant:target.name}}:undefined,measure:result.kind==='option'?undefined:{metric:source.measure.metric,quant:target.name}}:result;
 }
 function infer(n:Node,env:Record<string,Type>={}):Type{
  if(n.k==='ref'&&n.path.length===2&&['fetched_count','total_count','has_boundary_tie'].includes(n.path[1])){
   const targetType=Object.hasOwn(env,n.path[0])?env[n.path[0]]:p.bindings.get(n.path[0])?.type;
   if(n.path[1]==='has_boundary_tie'){
    if(targetType?.kind==='table')return n.resolvedType=scalar('Bool');
    if(targetType?.kind==='option'&&!Object.hasOwn(env,n.path[0])&&p.bindings.get(n.path[0])?.hasBoundaryTie)return n.resolvedType=scalar('Bool');
    if(targetType?.kind==='viewport')err(n,'has_boundary_tie is only available on top(N) results, not fit_to_view()',{code:'viewport-boundary-tie'});
    if(targetType?.kind==='option')err(n,'has_boundary_tie is only available on Table or top(1) |> into_opt() results',{code:'boundary-tie-context'});
   }else{
    if(targetType?.kind==='table')return n.resolvedType=scalar('Int');
    if(targetType?.kind==='viewport'){
     if(n.path[1]==='total_count')return n.resolvedType=scalar('Int');
     err(n,'fetched_count is unavailable on Viewport; each consuming widget chooses its own viewport budget',{
      code:'viewport-fetched-count',
      reason:'Viewport 代表视口策略，不同组件可按不同预算读取同一查询',
      suggestion:'用 '+n.path[0]+'.total_count 读取背后的精确原始行数'
     });
    }
   }
  }
  if(n.k==='projection')err(n,'$.field requires an input row context; use it in figure settings or map_opt');
  if(n.k==='nav')err(n,'Relation navigation ->'+n.role+' cannot be used as a scalar value',{code:'nav-in-expression',end:n.end,suggestion:'关系导航 ->'+n.role+' 只能写在 connect(...) 或 filter(exists(...)) 中。'});
  if(n.k==='context')err(n,'context! must directly initialize a top-level data declaration');
  if(n.k==='do'){
   const local={...env},names=new Set<string>();
   const pure=(value:Node):void=>{if(['context','query','select','tree'].includes(value.k)||value.k==='call'&&['input','source','table','node','from'].includes(value.name))err(value,'do blocks contain pure calculations; declare acquisition or relation plans in top-level data nodes');for(const item of Object.values(value)){if(Array.isArray(item)){for(const child of item)if(child&&typeof child==='object'&&'k'in child)pure(child);}else if(item&&typeof item==='object'&&'k'in item)pure(item as Node);}};
   pure(n);
   for(const binding of n.bindings){if(names.has(binding.name))err(binding,'Duplicate local binding '+binding.name);const t=infer(binding.value,local);names.add(binding.name);local[binding.name]=t;p.references.push({at:binding.at,path:[binding.name],type:t,rootType:t});}
   return n.resolvedType=infer(n.result,local);
  }
  if(n.k==='field'){const base=infer(n.base,env);if(base.kind==='table'&&['fetched_count','total_count'].includes(n.field))return n.resolvedType=scalar('Int');if(base.kind==='table'&&n.field==='has_boundary_tie')return n.resolvedType=scalar('Bool');if(base.kind==='viewport'){if(n.field==='total_count')return n.resolvedType=scalar('Int');if(n.field==='fetched_count')err(n,'fetched_count is unavailable on Viewport; each consuming widget chooses its own viewport budget',{code:'viewport-fetched-count'});if(n.field==='has_boundary_tie')err(n,'has_boundary_tie is only available on top(N) results, not fit_to_view()',{code:'viewport-boundary-tie'});}if(!['schema','range'].includes(base.kind))err(n,'Cannot access '+n.field+' on '+show(base));return base.fields![n.field];}
  if(n.k==='literal')return scalar(n.literal);
  if(n.k==='array'){
   if(!n.items.length)err(n,'Cannot infer the element type of an empty array');
   const inner=infer(n.items[0],env);
   for(const item of n.items.slice(1)){
    if(!same(inner,infer(item,env)))err(item,'Array elements must have the same type');
   }
   return {kind:'array',inner};
  }
  if(n.k==='object'){const fields:Record<string,Type>=Object.create(null);settle(n.fields,(f:Node)=>{if(Object.hasOwn(fields,f.name))err(f,'Duplicate field '+f.name);fields[f.name]=infer(f.value,env);});return{kind:'schema',fields};}
  if(n.k==='ref'){const v=variant(n);if(v){n.enumVariant=v;n.resolvedType=v.type;return v.type;}const [name,...path]=n.path;let t=env[name]??p.bindings.get(name)?.type;if(!t&&failed.has(name))throw new UpstreamTypeUnavailable();if(!t&&path.length&&env.out)err(n,'Unknown binding '+(n.displayPath??n.path)[0]+' after projection',{code:'projected-scope',reason:'project 后的字段属于新的结果；distinct 后也应通过当前结果名称访问',suggestion:'在 project 之后统一用 $.列名 引用当前结果字段；若需在后续 query! 中继续使用，先声明为顶层 data。'});if(!t){
   const spelling=(n.displayPath??n.path)[0];
   const visible=[...new Set([...Object.keys(env).filter(name=>!/^r\d+$/.test(name)),...[...p.bindings].filter(([,b])=>!b.internal).map(([name])=>name)])].slice(0,8);
   err(n,'Unknown binding '+spelling+(visible.length?'; available bindings: '+visible.join(', '):''),{
    code:'unknown-binding',suggestion:'使用当前查询中通过 from(... as x)、connect(... as y) 或 exists(... as y, ...) 声明的节点名，project 之后用 $.列名。'
   });
  }const rootType=t!;for(const key of path){if(t!.kind==='array'&&typeof key==='number'){t=t!.inner!;continue;}if(t!.kind==='table'&&p.bindings.get(name)?.result?.maxRows===1&&typeof key==='number'){
    const exact=p.bindings.get(name)?.result?.minRows===1;
    err(n,'Cannot access '+key+' on '+show(t!),{code:'table-index',suggestion:exact?'用 '+name+' |> into_one() 取得单行结构。':'用 '+name+' |> into_opt() 取得可选行，再用 map_opt(row, $.field) 选择列。'});
   }if(t!.kind==='table'&&p.bindings.get(name)?.result?.maxRows===1&&t!.inner?.fields?.[key]){
    const exact=p.bindings.get(name)?.result?.minRows===1;
    err(n,'Cannot access '+key+' on '+show(t!),{code:'table-row-access',suggestion:exact?'该表恒为一行。先写 data row = '+name+' |> into_one(); 再读 row.'+key+'。':'该表至多一行。用 map_opt('+name+' |> into_opt(), $.'+key+') 取得可空值。'});
   }if(!['schema','range'].includes(t!.kind))err(n,'Cannot access '+key+' on '+show(t!));const next=t!.fields![key];if(!next)err(n,'Unknown field '+(n.displayPath??n.path).join('.')+'; examples: '+Object.keys(t!.fields!).slice(0,8).join(', '));t=next;}n.resolvedType=t;p.references.push({at:n.at,path:n.displayPath??n.path,type:t!,rootType});return t!;}
  if(n.k==='unary'){
   const type=infer(n.value,env);
   if(n.op==='!'){
    if(!same(present(type),scalar('Bool')))err(n.value,'! requires Bool or Option(Bool); got '+show(type),{code:'boolean-operand'});
   }else{
    if(semantic(type)==='Duration')return type;
    if(!numeric(type))err(n,'Unary minus requires numeric type or Duration');
    calculation(n,type,'Negate');
   }
   return type;
  }
  if(n.k==='binary'){
   const [a,b]=settle([n.left,n.right],(v:Node)=>infer(v,env)),nullable=a.kind==='option'||b.kind==='option';const x=present(a),y=present(b);
   if(['&&','||'].includes(n.op)){
    settle([[n.left,a],[n.right,b]] as [Node,Type][],([operand,type])=>{
     if(!same(present(type),scalar('Bool')))
      err(operand,n.op+' requires Bool or Option(Bool); got '+show(type),{code:'boolean-operand'});
    });
    return nullable?optional(scalar('Bool')):scalar('Bool');
   }
   if(timeType(a)&&timeType(b)&&['==','!=','<','>','<=','>='].includes(n.op)){
    n.instantOperands=true;
    return n.resolvedType=nullable?optional(scalar('Bool')):scalar('Bool');
   }
   if(timeType(a)&&timeType(b)&&n.op==='-'){
    n.instantOperands=true;
    return n.resolvedType=nullable?optional(scalar('Duration')):scalar('Duration');
   }
   if(timeType(a)||timeType(b)){
    const left=timeType(a),right=timeType(b);
    if(left&&semantic(y)==='Duration'&&['+','-'].includes(n.op)||right&&semantic(x)==='Duration'&&n.op==='+')return n.resolvedType=nullable?optional(scalar('Instant')):scalar('Instant');
    if((left&&y.name==='Int'&&['+','-'].includes(n.op))||(right&&x.name==='Int'&&n.op==='+')){
     return err(n,'Instant arithmetic requires Duration (e.g. days(7), hours(24), minutes(30), seconds(60)), not bare Int',{code:'time-semantics',reason:'时刻偏移必须使用带明确时间单位的 Duration，不能直接使用无单位整数毫秒',suggestion:'使用 days(n)、hours(n)、minutes(n)、seconds(n) 或 milliseconds(n)；若要构造最近一段时间的滚动窗口，推荐 rolling_range(ctx.now, days(7))'});
    }
   }
   if(semantic(a)==='Duration'||semantic(b)==='Duration'){
    const bothDuration=semantic(a)==='Duration'&&semantic(b)==='Duration';
    if(bothDuration&&['==','!=','<','>','<=','>='].includes(n.op))return n.resolvedType=nullable?optional(scalar('Bool')):scalar('Bool');
    if(bothDuration&&['+','-'].includes(n.op))return n.resolvedType=nullable?optional(scalar('Duration')):scalar('Duration');
    if(n.op==='*'&&((semantic(a)==='Duration'&&y.name==='Int')||(semantic(b)==='Duration'&&x.name==='Int')))return n.resolvedType=nullable?optional(scalar('Duration')):scalar('Duration');
    if(['+','-','*','/','%'].includes(n.op))return err(n,'Duration permits subtraction, addition, integer scaling (*), and comparison');
   }
   if(['==','!=','<','>','<=','>='].includes(n.op)){calculation(n,a,'Compare');calculation(n,b,'Compare');if(!comparableTypes(x,y,n.op,model))err(n,'Cannot compare '+show(a)+' and '+show(b),{code:'incompatible-comparison',reason:'比较要求兼容的业务类型',suggestion:comparisonSuggestion(a,b)});if(sameQuantityFamily(x,y)&&x.conversionUnit!.scale!==y.conversionUnit!.scale)n.rightScale=y.conversionUnit!.scale/x.conversionUnit!.scale;const t=scalar('Bool');return nullable?optional(t):t;}
   if(!numeric(a)||!numeric(b))err(n,'Arithmetic requires numeric types, got '+show(a)+' and '+show(b));
   const operation:Record<string,string>={'+':'Add','-':'Subtract','*':'Multiply','/':'Divide','%':'Remainder'};calculation(n,a,operation[n.op]);calculation(n,b,operation[n.op]);
   if(n.op==='%'){if(x.kind!=='scalar'||y.kind!=='scalar'||x.name!=='Int'||y.name!=='Int')err(n,'Remainder requires Int operands');return n.resolvedType=optional(scalar('Int'));}
   let t:Type;
   if(x.kind==='nominal'||y.kind==='nominal'){
    if(!metricsCompatible(x,y))return err(n,'Numeric business types require matching metric and unit; got '+show(a)+' '+n.op+' '+show(b));
    if(same(x,y)&&['+','-'].includes(n.op))t=x.measure?x:y;
    else if(same(x,y)&&n.op==='/')t=scalar('Float');
    else if(x.kind==='nominal'&&y.kind==='scalar'&&['*','/'].includes(n.op))t=x;
    else if(x.kind==='scalar'&&y.kind==='nominal'&&n.op==='*')t=y;
    else return err(n,'Numeric business types require compatible units; got '+show(a)+' '+n.op+' '+show(b));
   }else t=scalar(n.op==='/'||x.name==='Float'||y.name==='Float'?'Float':'Int');
   return n.resolvedType=nullable||n.op==='/'?optional(t):t;
  }
  if(n.k==='call'){
   if(n.name==='convert!'){const target=conversionTarget(n);return checkConversion(n,infer(n.args[0],env),target);}
   if(n.name==='time_bucket'){
    const zoned=n.args.length===3;
    if(n.args.length<2||n.args.length>3)err(n,'time_bucket requires an Instant, a static BucketUnit, and an optional TimeZone');
    const input=infer(n.args[0],env),unit=bucketUnit(n.args[1]);
    if(!timeType(input))err(n.args[0],'time_bucket requires an Instant');
    if(zoned){const zone=infer(n.args[2],env);if(zone.kind==='option'||zone.name!=='TimeZone')err(n.args[2],'time_bucket requires a nonnullable TimeZone; obtain it from context! or construct TimeZone explicitly');n.calendarBucketUnit=unit;}else n.utcBucketUnit=unit;
    const result=scalar(isCalendarPart(unit)?'Int':'Instant');
    return n.resolvedType=input.kind==='option'?optional(result):result;
   }
   if(['utc_bucket','calendar_bucket'].includes(n.name)){
    err(n,n.name+' has been removed; use time_bucket(ts, unit) for UTC or time_bucket(ts, unit, zone) for a calendar timezone',{code:'time-semantics'});
   }
   if(Object.hasOwn(calendarFunctions,n.name)&&!(['is_empty','contains'].includes(n.name)&&n.args[0]&&infer(n.args[0],env).kind!=='range')){
    const args=settle(n.args,(a:Node)=>infer(a,env));
    try{const t=calendarFunctions[n.name].check(args);n.calendarFunction=true;return n.resolvedType=t;}catch(error){return err(n,(error as Error).message,{code:'calendar-type',reason:'日历运算要求显式区分日期、瞬时值、时长、时区和区间',suggestion:'按算子要求准备非空的业务类型；用 CalendarUnit/Weekday/DateOverflow 的枚举成员表达规则'});}
   }
   if(n.name==='instant_from_epoch_millis'){
    if(n.args.length!==1)err(n,'instant_from_epoch_millis requires one Int millisecond instant');
    const input=infer(n.args[0],env);
    if(input.kind!=='scalar'||input.name!=='Int')err(n.args[0],'instant_from_epoch_millis requires nonnullable Int');
    return n.resolvedType=scalar('Instant');
   }
   if(['milliseconds','seconds','minutes','hours','days'].includes(n.name)){
    if(n.args.length!==1)err(n,n.name+' requires one Int count');
    const input=infer(n.args[0],env);
    if(input.kind!=='scalar'||input.name!=='Int')err(n.args[0],n.name+' requires nonnullable Int');
    return n.resolvedType=scalar('Duration');
   }
   if(['to_epoch_millis','to_datetime_utc','to_datetime_tz'].includes(n.name)){
    const source=n.args.length>=1?infer(n.args[0],env):undefined;
    if(source&&present(source).name==='LocalDate'){
     err(n,n.name+' has been removed; LocalDate needs a TimeZone to determine an Instant boundary',{
      code:'time-semantics',
      reason:'LocalDate 只表示日历日期。确定日期边界对应的时刻需要业务时区。',
      suggestion:'使用 day_range(date, ctx.tz) 直接构造当地自然日 TimeRange，或用 at_time(date, "06:30", ctx.tz) 构造日内时刻'
     });
    }
    err(n,n.name+' has been removed; Instant unifies time encodings automatically (use Instant("...") or instant_from_epoch_millis(ms) to parse literals)',{code:'time-semantics'});
   }
   if(p.host?.functions[n.name]){
    try{return n.resolvedType=p.host.functions[n.name].check(settle(n.args,(a:Node)=>infer(a,env)),n.args.map((a:Node)=>{try{return constant(a);}catch{return undefined;}}));}catch(e){return err(n,(e as Error).message);}
   }
   if(n.name==='lookup'){
    if(n.args.length===2)n.args[1]=configObject(n.args[1]);
    if(n.args.length!==2||n.args[1].k!=='array'||!n.args[1].items.length)err(n,'lookup requires a value and a nonempty static [{value, label}] table');
    const input=present(infer(n.args[0],env));let output:Type|undefined;const keys=new Set<string>();
    for(const entry of n.args[1].items){
     if(entry.k!=='object'||entry.fields.length!==2||!entry.fields.some((f:Node)=>f.name==='value')||!entry.fields.some((f:Node)=>f.name==='label'))err(entry,'lookup entries require exactly value and label');
     const key=entry.fields.find((f:Node)=>f.name==='value').value,label=entry.fields.find((f:Node)=>f.name==='label').value;
     const constant=(v:Node):boolean=>!!variant(v)||v.k==='literal'&&v.value!==null||v.k==='unary'&&v.op==='-'&&v.value.k==='literal'&&typeof v.value.value==='number'||v.k==='call'&&p.types.get(v.name)?.kind==='nominal'&&v.args.length===1&&constant(v.args[0]);
     if(!constant(key)||!constant(label))err(entry,'lookup keys and labels must be static scalar constants');
     const kt=infer(key),lt=infer(label);if(!same(input,kt))err(key,'lookup key type must match '+show(input));
     if(!['scalar','nominal'].includes(lt.kind))err(label,'lookup label must be a logical scalar');
     if(output&&!same(output,lt))err(label,'lookup labels must have the same type');output=lt;
     const identity=(v:Node):string=>v.enumVariant?JSON.stringify(v.enumVariant.name):v.k==='literal'?JSON.stringify(v.value):v.k==='unary'?JSON.stringify(-v.value.value):identity(v.args[0]);
     const id=identity(key);if(keys.has(id))err(key,'Duplicate lookup key');keys.add(id);
    }
    return optional(output!);
   }
   if(['in_subnet','not_in_subnet'].includes(n.name)){
    if(n.args.length!==2)err(n,n.name+' requires address and canonical subnet Strings');
    const types=n.args.map((a:Node)=>infer(a,env));
    if(types.some((t:Type)=>present(t).kind!=='scalar'||present(t).name!=='String'))err(n,'IPv4 operations require String operands');
    return n.resolvedType=optional(scalar('Bool'));
   }
   if(['contains','not_contains','starts_with','ends_with','contains_exact','starts_with_exact','ends_with_exact'].includes(n.name)){
    if(n.args.length!==2)err(n,n.name+' requires two String operands');
    const ts=n.args.map((a:Node)=>infer(a,env)),first=present(ts[0]),second=present(ts[1]);
    const stringLike=(t:Type)=>t.kind==='scalar'&&t.name==='String'||t.kind==='nominal'&&!t.codec?.variants&&t.inner?.kind==='scalar'&&t.inner.name==='String';
    if(!stringLike(first)||second.kind!=='scalar'||second.name!=='String')err(n,n.name+' requires String operands');
    return n.resolvedType=ts.some((t:Type)=>t.kind==='option')?optional(scalar('Bool')):scalar('Bool');
   }
   if(['difference','ratio','growth_rate'].includes(n.name)){
    if(n.args.length!==2)err(n,n.name+' requires two compatible numeric operands');
    const a=infer(n.args[0],env),b=infer(n.args[1],env),x=present(a),y=present(b);
    const ratioFamily=n.name==='ratio'&&sameQuantityFamily(x,y);
    if(!numeric(a)||!numeric(b)||(!ratioFamily&&(!metricsCompatible(x,y)||!same(x,y)&&!(x.kind==='scalar'&&y.kind==='scalar'))))err(n,n.name+' requires compatible numeric business types');
    const operation=n.name==='difference'?'Difference':n.name==='ratio'?'Ratio':'GrowthRate';calculation(n,a,operation);calculation(n,b,operation);
    if(ratioFamily&&x.conversionUnit!.scale!==y.conversionUnit!.scale)n.rightScale=y.conversionUnit!.scale/x.conversionUnit!.scale;
    const result=n.name==='difference'?x.kind==='nominal'?(x.measure?x:y):scalar(x.name==='Float'||y.name==='Float'?'Float':'Int'):sharedTypes.Ratio;
    return n.resolvedType=n.name!=='difference'||a.kind==='option'||b.kind==='option'?optional(result):result;
   }
   if(n.name==='into_opt'&&n.args.length===1){
    const [source]=n.args;
    const input=infer(source,env);
    const table=source.k==='ref'&&source.path.length===1&&!Object.hasOwn(env,source.path[0])?p.bindings.get(source.path[0]):undefined;
    if(input.kind==='option'&&input.inner?.kind==='schema'){
     const name=expressionHint(source)??'prepared';
     err(n,'into_opt input is already an optional row',{code:'plan-operator-context',reason:name+': '+show(input)+' 已经是可选单行结果，无需再次取首行',suggestion:'直接引用 '+name+'；读取列用 map_opt('+name+', $.field)，或在 tree! 中用 if let Some(row) 解构'});
    }
    if(!table||table.pivot||input.kind!=='table'||input.inner?.kind!=='schema')err(n,'into_opt requires a bound Table(Schema)');
    return n.resolvedType=checkBoundRow(n,source.path[0],'into_opt')??optional(input.inner!);
   }
   if(n.name==='into_one'&&n.args.length===1){
    const [source]=n.args;
    const input=infer(source,env);
    const table=source.k==='ref'&&source.path.length===1&&!Object.hasOwn(env,source.path[0])?p.bindings.get(source.path[0]):undefined;
    if(input.kind==='schema'){
     const name=expressionHint(source)??'prepared';
     err(n,'into_one input is already a single row',{code:'plan-operator-context',reason:name+': '+show(input)+' 已经是单行结果，无需再次解包',suggestion:'直接通过 '+name+'.字段 读取列'});
    }
    if(!table||table.pivot||input.kind!=='table'||input.inner?.kind!=='schema')err(n,'into_one requires a bound Table(Schema)');
    return n.resolvedType=checkBoundRow(n,source.path[0],'into_one')??input.inner!;
   }
   if(n.name==='map_opt'){
    if(n.args.length!==2||n.args[1].k!=='projection')err(n,'map_opt requires an optional row and $.field');
    const input=infer(n.args[0],env),projection=n.args[1];
    if(input.kind!=='option'||input.inner?.kind!=='schema')err(n,'map_opt requires Option(Schema); got '+show(input),{code:'optional-row',reason:'map_opt 消费可选的单行结果，不消费表或普通标量',suggestion:'整表聚合等已证明至多一行的查询可直接在末尾接 into_opt()。若要从多行选首行，用 order_by(...) |> top(1) |> into_opt()，再用 $.field 选择字段。'});
    const field=checkedProjection(projection,input.inner!);
    return n.resolvedType=optional(field);
   }
   if(['is_some','is_none'].includes(n.name)){if(n.args.length!==1||infer(n.args[0],env).kind!=='option')err(n,n.name+' requires Option(T)');return scalar('Bool');}
   if(n.name==='round'){if(n.args.length<1||n.args.length>2)err(n,'round requires a number and optional precision 0..15');const t=infer(n.args[0],env);if(!numeric(t))err(n,'round requires numeric input');calculation(n,t,'Round');if(n.args[1]&&(n.args[1].k!=='literal'||!Number.isInteger(n.args[1].value)||n.args[1].value<0||n.args[1].value>15))err(n,'round precision must be a static integer 0..15');const output=present(t).kind==='nominal'?present(t):scalar('Float');return n.resolvedType=t.kind==='option'?optional(output):output;}
   if(n.name==='deny_none')err(n,'deny_none is only allowed at the outermost level of a project field');
   if(n.name==='concat'){if(!n.args.length)err(n,'concat requires at least one String');const types=n.args.map((a:Node)=>infer(a,env));if(types.some((t:Type)=>present(t).name!=='String'))err(n,'concat requires String arguments');return types.some((t:Type)=>t.kind==='option')?optional(scalar('String')):scalar('String');}
   if(n.name==='case_when'){if(n.args.length!==3)err(n,'case_when requires condition, then value and else value');bool(n.args[0],infer(n.args[0],env));const a=infer(n.args[1],env),b=infer(n.args[2],env);if(!same(present(a),present(b))||!metricsCompatible(present(a),present(b)))err(n,'case_when branches require the same type');const base=present(a).measure?a:present(b).measure?b:a;return a.kind==='option'||b.kind==='option'?optional(present(base)):base;}
   if(n.name==='least'||n.name==='greatest'){if(n.args.length!==2)err(n,n.name+' requires 2 arguments');const a=infer(n.args[0],env),b=infer(n.args[1],env),pa=present(a),pb=present(b);if(pa.name==='Bool'||pb.name==='Bool'||pa.codec?.variants||pb.codec?.variants)err(n,n.name+' does not support Bool or Enum operands');const bothNum=numeric(a)&&numeric(b)&&!pa.measure&&!pb.measure&&pa.kind==='scalar'&&pb.kind==='scalar';if(!bothNum&&(!same(pa,pb)||!metricsCompatible(pa,pb)))err(n,n.name+' operands require the same type and unit');const base=bothNum?(pa.name==='Float'||pb.name==='Float'?scalar('Float'):scalar('Int')):(pa.measure?pa:pb.measure?pb:pa);return a.kind==='option'||b.kind==='option'?optional(base):base;}
   if(n.name==='input')err(n,'input() requires an explicitly typed declaration: data request: Params = input();');
   if(n.name==='or'){
    const [left,right]=n.args;
    const first=infer(left,env),fallback=infer(right,env);
    if(first.kind!=='option'){
     const details=first.name==='Bool'&&present(fallback).name==='Bool'?{
      code:'or-requires-option',suggestion:'布尔逻辑或用 `(a) || (b)`。`or` 只在左值为空时取右值。'
     }:undefined;
     err(left,'or requires Option(T); got '+show(first),details);
    }
    if(fallback.kind!=='option'||!same(first,fallback)||!metricsCompatible(present(first),present(fallback)))err(right,'or fallback requires '+show(first)+'; got '+show(fallback),{
     suggestion:same(present(first),fallback)?'使用 unwrap_or 传入非空默认值。':undefined
    });
    return first;
   }
   if(n.name==='unwrap_or'){
    if(n.args.length!==2)err(n,'unwrap_or requires a value and a fallback');
    const a=infer(n.args[0],env),b=infer(n.args[1],env);
    if(a.kind!=='option'||!compatible(a.inner!,b)||!metricsCompatible(a.inner!,b)){
     const value=expressionHint(n.args[0]),fallback=expressionHint(n.args[1]);
     const types='第一个参数 '+(value??'（表达式）')+': '+show(a)+'；默认值 '+(fallback??'（表达式）')+': '+show(b);
     err(n,'unwrap_or requires Option(T) and T; got '+show(a)+' and '+show(b),{code:'unwrap_or-types',reason:types+'。'+(a.kind!=='option'?'第一个参数已经是非空值':'默认值必须是与可空值兼容的非空类型'),suggestion:a.kind!=='option'?'仅将此调用替换为 '+(value??'第一个参数')+'；保留其他可空值的兜底':'提供同一业务类型的非空默认值；若需要丢弃空值行，改在投影字段最外层使用 deny_none'});
    }
    return a.inner!;
   }
   if(n.name==='is_empty'){if(n.args.length!==1||infer(n.args[0],env).kind!=='table')err(n,'is_empty requires a table');return scalar('Bool');}
   const t=p.types.get(n.name);
   if(t?.kind==='scalar'&&semantic(t)==='Duration')err(n,'Construct Duration using milliseconds(n), seconds(n), minutes(n), hours(n), or days(n)');
   if(t?.kind==='scalar'&&['Instant','LocalDate','TimeZone'].includes(semantic(t)??'')){
    if(n.args.length!==1)err(n,'Time constructor requires one String value');
    const input=infer(n.args[0],env);
    if(semantic(t)==='Instant'&&input.kind==='scalar'&&input.name==='Int')err(n,'Instant("...") requires an ISO-8601 string with an explicit UTC offset; use instant_from_epoch_millis(ms) for integer milliseconds',{code:'time-semantics'});
    if(input.kind!=='scalar'||input.name!=='String')err(n,'Time constructor requires a String representation');
    return n.resolvedType=t;
   }
   if(t?.kind==='nominal'&&n.args.length===1){
    if(t.codec?.variants)err(n,'Use a static enum variant: '+n.name+'::Variant');
    else assign(n.args[0],t.inner!,env);return t;
   }
   if(n.name==='pivot')err(n,'pivot requires a remote query pipeline',{
    code:'plan-operator-context',
    reason:'pivot 消费远端计划中已投影的行。',
    suggestion:'在 query! 内写 rows |> pivot({...})。用 dari_kg_info 点读 ops::pivot 查看完整参数。'
   });
   if(['into_opt','into_one','fit_to_view','count','truncate','nth','top','filter','project','order_by','group_by','distinct','from','join','union','union_all','intersect','except'].includes(n.name)){
    err(n,n.name+' requires a query pipeline context',{code:'plan-operator-context',reason:n.name+' 是关系计划算子，不是顶层标量函数',suggestion:n.name==='into_opt'?'在原查询的末尾对已证明至多一行的表使用 into_opt()。若要从多行中选首行，先按业务口径 order_by(...) |> top(1)。':n.name==='into_one'?'在原查询的末尾对已证明恒为一行的表使用 into_one()（例如 group_by({}) |> project({...}) |> into_one()）。':n.name==='fit_to_view'?'在 query! 管道末尾对已排序的查询使用 |> fit_to_view()，交给 Table 或图表组件按视口自动适配展示（Answer 表格前 10 条、Report 表格前 20 条、图表前 100 条）。':n.name==='count'?'在 query! 块内对查询管道使用 |> count()，或在 project({...}) 内使用 count()。':'在 query! 块内组合模型查询计划。'});
   }
   const matches=[...p.types].filter(([name,t])=>name.endsWith('::'+n.name)&&t.kind==='nominal'&&!t.codec?.variants);
   if(matches.length===1&&n.args.length===1)err(n,'Unknown constructor '+n.name,{
    code:'constructor-namespace',end:n.end,suggestion:'模型发布的同名构造器为 '+matches[0][0]+'(...)。'
   });
   err(n,'Unknown built-in '+n.name+'; arbitrary function execution is unavailable');
  }
  return err(n,'Unsupported expression '+n.k);
 }
 function constant(n:Node|undefined,fields?:Record<string,Type>,path='option'):any{
  if(!n)return err({k:'literal',at:0},'Expected a previously declared static option');
  if(n.k==='literal')return n.value;
  if(n.k==='unary'&&n.op==='-')return -constant(n.value,fields,path);
  if(n.k==='binary'&&['+','-','*'].includes(n.op)){const a=constant(n.left,fields,path),b=constant(n.right,fields,path);if(typeof a==='number'&&typeof b==='number')return n.op==='+'?a+b:n.op==='-'?a-b:a*b;}
  if(n.k==='call'&&['milliseconds','seconds','minutes','hours','days'].includes(n.name)&&n.args.length===1){
   const count=constant(n.args[0],fields,path);
   const factors:Record<string,number>={milliseconds:1,seconds:1000,minutes:60000,hours:3600000,days:86400000};
   return scaleDuration(count,factors[n.name],n.name);
  }
  // Builtins may probe staticness of dynamic arguments; only presentation options publish findings.
  if(n.k==='object'){const evaluate=(f:Node)=>[f.name,constant(f.value,fields,path+'.'+f.name)];return Object.fromEntries(fields?settle(n.fields,evaluate):n.fields.map(evaluate));}
  if(n.k==='array'){const evaluate=({item,index}:{item:Node;index:number})=>constant(item,fields,path+'['+index+']'),items=n.items.map((item:Node,index:number)=>({item,index}));return fields?settle(items,evaluate):items.map(evaluate);}
  if(n.k==='projection'){if(!fields)return err(n,'$.field requires an input row context');const type=checkedProjection(n,{kind:'schema',fields});if(n.path.length>1)fields[n.path.join('.')]=type;return n.path.join('.');}
  if(n.k==='ref'){
   const v=variant(n);if(v)return Object.freeze({[Symbol.for('dari.enum')]:true,enum:v.type.name,variant:v.name});
   if(failed.has(n.path[0]))throw new UpstreamTypeUnavailable();
   const binding=p.bindings.get(n.path[0]);
   if(!binding)err(n,'Unknown static option '+expressionHint(n)+' in '+path,{code:'static-option',reason:'配置中的裸标识被解释为已声明的静态绑定，不是数据列名',suggestion:fields&&n.path.length===1&&Object.hasOwn(fields,n.path[0])?'字段选择写 $.'+n.path[0]+'；列名配置也可写 '+JSON.stringify(n.path[0]):'文本配置加双引号；字段选择写 $.字段名；静态绑定需先声明'});
   if(!('value' in binding!))return err(n,'Expected a static presentation or builtin option');
   let value:any=binding!.value;for(const key of n.path.slice(1)){if(value==null||!Object.hasOwn(value,key))err(n,'Unknown static option '+expressionHint(n)+' in '+path);value=value[key];}return value;
  }
  return err(n,'Expected a static presentation or builtin option');
 }
 return {infer,assign,constant,type,variant,settle,bucketUnit,conversionTarget};
}
export function createQuerySession(source:string,model:ModelPort|undefined,environment:Environment,
 finding:(error:unknown)=>void,warn:WarnReporter){
 const references:CheckedReference[]=[];
 const p={bindings:environment.bindings,references};
 const surfaceWitnesses=new WeakMap<Type,{
  row:(site:Node,kind:'into_one'|'into_opt')=>CheckedIntent;
  display:(site:Node,display:Display)=>CheckedIntent;
  bind:(ref:Node,checked:CheckedIntent)=>Binding|undefined;
 }>();
 const sourceOffsets=new SourceOffsets(source);
 function requireDisplay(ref:Node,display:Display):boolean{
  const type=p.bindings.get(ref.path[0])?.type;
  const resume=type&&surfaceWitnesses.get(type);
  if(!resume)return false;
  resume.display(ref,display);
  return true;
 }
 function consume(ref:Node,component:string,display?:Display){
  const type=p.bindings.get(ref.path[0])?.type;
  if(!type)return;
  if(!display&&type.kind==='pivot')display={component,kind:'pivot',rows:presentationLimit(component,true),
   columns:component==='Table'?MAX_PIVOT_TABLE_COLUMNS:MAX_PIVOT_COLUMNS};
  if(!display)return;
  const witness=surfaceWitnesses.get(type);
  if(!witness)return err(ref,'Missing model intent for display',{code:'model-protocol'});
  return witness.bind(ref,witness.display(ref,display));
 }
 function checkBoundRow(site:Node,name:string,kind:'into_one'|'into_opt'){
  let binding=p.bindings.get(name)!;
  const original=binding.type;
  while(binding.alias){
   name=binding.alias;
   binding=p.bindings.get(name)!;
   if(!binding||binding.type!==original)err(site,'Invalid alias for '+name);
  }
  if(binding.literalRows!==undefined){
   const length=binding.literalRows;
   if(kind==='into_opt'&&length>1)err(site,'into_opt requires a proven result bound <= 1',{code:'optional-row-bound',reason:`字面量有 ${length} 行`,suggestion:'请提供至多一行。远端查询可按业务排序后用 top(1)。'});
   if(kind==='into_one'&&length!==1)err(site,'into_one requires a proven exact bound 1..=1',{code:'exact-row-bound',reason:`字面量有 ${length} 行`,suggestion:'请提供恰好一行。'});
   return;
  }
  const resume=surfaceWitnesses.get(binding.type);
  if(resume){
   const checked=resume.row(site,kind);
   if(checked.resultKind!==kind)err(site,'Model result conversion does not match the authored query');
   if(kind==='into_opt'?checked.maxRows!==0&&checked.maxRows!==1:checked.minRows!==1||checked.maxRows!==1)
    err(site,'Model result bounds contradict '+kind);
   if(!same(checked.element,binding.type.inner!))err(site,'Model conversion changed the bound table schema');
   return refined(kind==='into_opt'?optional(checked.element):checked.element,checked);
  }
  return err(site,'Missing model intent for '+name);
 }
 let batch:ReturnType<NonNullable<ModelPort['compileProgram']>>|undefined;
 const programRefs:Node[]=[];
 let querySources:Node[]=[];
 function prepare(declarations:Node[],bindings=p.bindings){
  if(!model?.compileProgram)return;
  const sources=new Map<string,Node>(),aliases=new Map<string,string>(),outputs=new Set<string>();
  const visibility:{name:string;first:number}[]=[];
  const projections=new Map<string,{name:string;source:string;member:string;optional:boolean}>();
  const conversions=new Map<string,{name:string;kind:string}>();
  for(const d of declarations){
   if(d.value?.k==='query'){
    if(sources.has(d.name))continue;
    sources.set(d.name,d);
    if(d.annotation||d.declarationKind!=='data')outputs.add(d.name);
    referencesIn(d.value,n=>{if(n.k==='ref')programRefs.push(n);});
   }else{
    if(sources.size&&d.declarationKind==='data')visibility.push({name:d.name,first:sources.size});
    referencesIn(d.value,n=>{
     if(n.k==='ref'&&sources.has(n.path[0]))outputs.add(n.path[0]);
     if(n.k==='call'&&['into_one','into_opt'].includes(n.name)){
      const key=n.args[0]?.path?.[0],name=aliases.get(key)??key;
      if(sources.has(name))conversions.set(name+'#'+n.name,{name,kind:n.name});
     }
    });
    const optional=d.value?.k==='call'&&d.value.name==='map_opt';
    const base=optional?d.value.args[0]:d.value;
    if(base?.k==='ref'){
     const key=base.path[0],source=aliases.get(key)??key;
     const member=optional?d.value.args[1]?.path?.[0]:base.path[1]??'';
     if(!member&&!optional)aliases.set(d.name,source);
     const inherited=projections.get(key);
     if(!member&&!optional&&inherited)projections.set(d.name,{...inherited,name:d.name});
     else if(sources.has(source)&&member!==undefined)projections.set(d.name,{name:d.name,source,member,optional});
    }
   }
  }
  querySources=[...sources.values()];
  if(!sources.size)return;
  const {program,origins}=programInput(querySources,bindings,sourceOffsets,[...outputs],[...conversions.values()],
   [...projections.values()].filter(p=>programRefs.some(n=>n.path[0]===p.name)),
   visibility.filter(v=>programRefs.some(n=>n.path[0]===v.name)));
  try{batch=model.compileProgram(program,origins);}
  catch(error){batch=new Map([...sources.keys()].map(name=>[name,()=>{throw error;}]));}
 }
 function consumeProof(declaration:Node,decode:import('./model.ts').SurfaceCheck){
  const ast=declaration.value;
  const input=surfaceInput(ast,p.bindings,sourceOffsets);
  function located(d:ModelDiagnostic,site:Node){
   const loc=d.locs?.find(l=>l.source==='<input>');
   const range=loc&&sourceOffsets.toChars({start:loc.start.offset,end:loc.end.offset});
   const at=range?.start??site.at,end=range?.end??site.end;
   const diagnostic=normalizeModelDiagnostic(d);
   if(!diagnostic.code){
    const field=/^(\$\.[^:]+): unknown field$/.exec(diagnostic.message);
    diagnostic.code=field?'model-protocol':'model-capability';
    if(field)diagnostic.reason??=`模型与调用方的解码契约不一致，未识别字段 ${field[1]}。`;
   }
   // Render model identifiers only in diagnostics. Never rebuild a plan from them.
   const owner=range&&querySources.find(d=>d.value.at<=range.start&&range.end<=d.value.end);
   const root=(owner?.value??ast).start?.args?.[0];
   function display(text:string){
    return text.replace(/(?:@local\/\d+\/\d+\/)?node_0(?:_(\w+))?\b|[\w/]+/g,(token,member,offset)=>{
     if(root?.k==='bind'&&/^(?:@local\/\d+\/\d+\/)?node_0(?:_|$)/.test(token))return member?`${root.name}.${member}`:root.name;
     if(text.slice(0,offset).endsWith('::'))return token;
     if(diagnostic.code?.startsWith('relation-')){
      const relation=Object.values(model?.relations??{}).find(r=>r.id===token);
      if(relation)return relation.symbol;
     }
     return Object.entries(model?.types??{}).find(([,type])=>type.modelLogical===token&&type.kind==='nominal')?.[0]??token;
    });
   }
   for(const key of ['message','reason','suggestion'] as const){
    const value=diagnostic[key];
    if(value)diagnostic[key]=display(value);
   }
   return {...diagnostic,...(owner&&owner!==declaration?{asset:owner.name}:{}),at,end,expression:source.slice(at,end),stage:'model' as const,related:d.locs};
  }
  function readResult(){
   try{
    const result=decode(ast,input.environment,input.origins);
    const {resultKind,minRows,maxRows}=result.shape;
    const terminal=ast.steps.at(-1)?.name;
    const expected=terminal==='count'||terminal==='count_distinct'?'into_scalar':
     terminal==='into_one'||terminal==='into_opt'?terminal:undefined;
    if((resultKind??undefined)!==expected)throw Error('Model result conversion does not match the authored query');
    if(resultKind&&(resultKind==='into_opt'?maxRows!==0&&maxRows!==1:minRows!==1||maxRows!==1))
     throw Error('Model result bounds contradict '+resultKind);
    if(maxRows!==undefined&&(!Number.isSafeInteger(maxRows)||maxRows<0)||minRows!==undefined&&(!Number.isSafeInteger(minRows)||minRows<0||maxRows!==undefined&&minRows>maxRows))
     throw Error('Invalid model result bounds');
    return result;
   }
   catch(error){
    const findings=(error as ModelCheckFailure)?.diagnostics??[{message:modelErrorText(error)}];
    throw new DiagnosticFailure(source,findings.map(d=>located(d,ast)));
   }
  }
  const {shape,dependencies:names,parameters:slots,references:uses,warnings,variant}=readResult();
  for(const notice of warnings??[])warn(located(notice,ast));
  function externalReference(node:Node){
   const rootType=p.bindings.get(node.path[0])?.type;
   if(!rootType)return err(node,'Unknown external binding '+node.path[0]);
   const type=node.path.slice(1).reduce((t:Type,key:string)=>t.fields?.[key]??err(node,'Unknown external field '+key),rootType);
   return {at:node.at,path:node.path,type,rootType};
  }
  const parameters=slots.map(({name,field})=>{
   const node=input.refs.find(r=>r.path.join('.')===name)??programRefs.find(r=>r.path.join('.')===name);
   if(!node)return err(ast,'Unknown query parameter '+name);
   const ref={...node,resolvedType:externalReference(node).type};
   return field?{k:'field',base:ref,field,at:node.at,end:node.end}:ref;
  });
  for(const node of input.refs)if(names.includes(node.path.join('.')))references.push(externalReference(node));
  for(const use of uses){
   const dataset=model!.datasets[use.dataset];if(!dataset)continue;
   const rootType:Type={kind:'schema',fields:Object.fromEntries(Object.entries(dataset.members).map(([k,m])=>[k,m.type]))};
   const path=input.refs.find(r=>r.at===use.at)?.path??[use.alias];
   references.push({at:use.at,path,rootType,symbol:use.member?use.dataset+'.'+use.member:use.dataset,type:use.member?rootType.fields![use.member]:rootType});
  }
  if(shape.maxRows===undefined||shape.maxRows>MAX_RESULT_ROWS)err(ast,
   `Remote execution requires a proven result bound (${shape.maxRows??'unbounded'})`,
   {stage:'model',code:'remote-row-bound',suggestion:renderModelDiagnosticSuggestion('remote-row-bound',undefined)});
  const {element,resultKind,viewport,container}=shape;
  if(resultKind==='into_scalar'&&(Object.keys(element.fields??{}).length!==1||!element.fields?.count||!same(element.fields.count,scalar('Int'))))
   err(ast,'Model result must be a single exact count column');
  const axes=shape.pivot,fields=element.fields!;
  const business=viewport?.business_pivot;
  if(business&&(!axes?.rank_columns||container!=='viewport'||business.index!==axes.index||business.columns!==axes.columns||
     business.values!==axes.values||!Number.isSafeInteger(business.max_columns)||business.max_columns<axes.max_columns||
     (business.rank_columns&&business.rank_columns!==axes.rank_columns)))err(ast,'Invalid model viewport pivot');
  if(axes){
   for(const bound of [shape.pivotIndexBound,shape.pivotColumnBound])if(bound!==undefined&&(!Number.isSafeInteger(bound)||bound<0))err(ast,'Invalid model pivot bound');
   if(!fields[axes.index]||!fields[axes.columns]||!fields[axes.values])err(ast,'Missing model pivot field');
  }
  const binding=bindQueryResult(ast,parameters,shape);
  const {type}=binding;
  function displayShape(site:Node,display:Display){
   const complete=!!viewport&&!!axes&&display.kind==='pivot'&&display.component==='Table';
   if(!complete){checkDisplay(site,shape,display);return shape;}
   const {shape:checked,parameters,dependencies}=alternate(site,'complete');
   if(!same(checked.element,element)||checked.receipt.contractId!==shape.receipt.contractId||
      checked.container!=='table'||checked.viewport||
      dependencies.length!==names.length||dependencies.some((name,i)=>name!==names[i])||
      parameters.length!==slots.length||parameters.some(({name,field},i)=>name!==slots[i].name||field!==slots[i].field))
    return err(site,'Inconsistent model display proof',{code:'model-protocol',stage:'model'});
   const expected=business??axes,actual=checked.pivot;
   if(!!expected!==!!actual||expected&&actual&&(actual.index!==expected.index||actual.columns!==expected.columns||
      actual.values!==expected.values||actual.rank_columns!==expected.rank_columns||actual.max_columns!==expected.max_columns||
      actual.max_rows!==expected.max_rows||checked.maxRows===undefined||checked.maxRows>MAX_RESULT_ROWS))
    return err(site,'Invalid model display pivot',{code:'model-protocol',stage:'model'});
   for(const bound of [checked.pivotIndexBound,checked.pivotColumnBound])
    if(bound!==undefined&&(!Number.isSafeInteger(bound)||bound<0))return err(site,'Invalid model pivot bound');
   checkDisplay(site,checked,display);
   return checked;
  }
  function alternate(site:Node,kind:string){
   try{
    if(!variant)throw Error('Missing query variant '+kind);
    return variant(kind);
   }catch(error){
    const findings=(error as ModelCheckFailure)?.diagnostics??[{message:modelErrorText(error)}];
    throw new DiagnosticFailure(source,findings.map(d=>located(d,site)));
   }
  }
  function rowShape(site:Node,kind:'into_one'|'into_opt'){
   return alternate(site,kind).shape;
  }
  const ordering=shape.ordering??[];
  if(ordering.some(t=>!Object.hasOwn(fields,t.key)||!['asc','desc'].includes(t.direction)))
   err(ast,'Invalid model result ordering',{stage:'model',code:'model-protocol'});
  function bindDisplay(ref:Node,checked:CheckedIntent):Binding|undefined{
   if(checked.container===container)return;
   ref.path=[declaration.name+'#table'];
   return {...binding,internal:true,viewPriority:false,businessSeriesLimit:undefined,type:refined(type,checked),
    modelPlan:checked.plan,pivot:checked.pivot,viewport:checked.viewport,includeTotal:false,
    result:{...binding.result!,container:'table',minRows:checked.minRows,maxRows:checked.maxRows,keyColumns:checked.keyColumns}};
  }
  surfaceWitnesses.set(type,{row:rowShape,display:displayShape,bind:bindDisplay});
  const plan={...shape.sqlTemplate,parameters,executable:shape.plan};
  return {type,plan,binding,dependencies:new Map<string,Binding>()};
 }
 function compile(declaration:Node){
  if(!model)return err(declaration.value,'query! requires a model',{stage:'model',code:'model-unavailable'});
  const result=batch?.get(declaration.name);
  if(result==='blocked'||result==='intermediate')throw new UpstreamTypeUnavailable();
  if(!result)return err(declaration.value,'query! requires compile_program v1',{stage:'model',code:'model-protocol'});
  return consumeProof(declaration,result);
 }
 return {prepare,intermediate:(name:string)=>batch?.get(name)==='intermediate',compile,consume,requireDisplay,references,checkBoundRow};
}

// A single embedded query needs no host declarations or presentation tree.
export function compileQuery(source:string,start:number,model:ModelPort,bindings:ReadonlyMap<string,ExternalData>=new Map()){
 const {node,end}=parseQuery(source,start);
 const types=new Map([...Object.entries(builtinTypes),...Object.entries(model.types??{})]);
 const warnings:import('./diagnostics.ts').Diagnostic[]=[];
 const fail=(error:unknown):never=>{throw error;};
 const session=createQuerySession(source,model,{types,bindings,failed:new Set()},fail,d=>warnings.push({...d,stage:d.stage??'model',severity:'warning'}));
 const declaration={k:'declaration',name:'@query',declarationKind:'data',value:node,at:start};
 session.prepare([declaration]);
 return {...session.compile(declaration),references:session.references,warnings,end};
}
