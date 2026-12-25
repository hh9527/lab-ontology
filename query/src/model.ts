import {MAX_TOP_ROWS,MAX_RESULT_ROWS,MAX_PIVOT_COLUMNS} from './plan.ts';
export type BucketUnit='Year'|'Quarter'|'Month'|'Week'|'Day'|'Hour'|'Raw'|'HourOfDay'|'DayOfWeek'|'MonthOfYear';
type SqlRow=Record<string,unknown>;
import type {Type} from './compiler.ts';
import type {InputOrigin} from './source.ts';
import type {ModelLocation} from './syntax.ts';
export const MODEL_ABI_VERSION='dari-model/v5';

export type ValueCodec={variantLabels?:Readonly<Record<string,string>>;variants?:readonly string[];order?:readonly string[];operations?:readonly string[];parse(value:unknown):unknown;encode(value:unknown):unknown;decode(value:unknown):unknown};

// Exported identities are static model symbols, never runtime String parameters.
export type GroupingDimension = {
    temporal?:boolean;
    name:string;
    keys:readonly string[];
    nullable_keys:readonly string[];
    description:string;
    lookup_identity?:string|null;
    lookup_domain?:string|null;
};
export type IdentityTarget = {member:string;logical:string;role:'record'|'subject'|'reference'};
export type IdentityLift = {concrete:string;abstract_type:string};
export type DatasetSymbol = {
    kind:'dataset'; id:string; symbol:string; rowType?:string; dimensions?:readonly GroupingDimension[]; grainKeys?:readonly string[]; identityKeys?:readonly string[]; identityAttributes?:readonly string[]; identityTargets?:readonly IdentityTarget[]; members:Record<string,MemberSymbol>;
};
export type MemberCapabilities = {projectable:boolean;groupable:boolean;filters:readonly string[];orderable:boolean};
export type MemberSymbol = {
    variantSourceCounts?:Readonly<Record<string,number>>;
    kind:'dimension'|'measure'; id:string; symbol:string; owner:string; type:Type; capabilities?:MemberCapabilities; sumSource?:string; observation?:boolean;
};
export type RelationSymbol={fromIdentityDeterminesJoin?:boolean;toIdentityDeterminesJoin?:boolean;paths?:readonly (readonly [string,string])[];fromRole?:string;toRole?:string;kind:'relation';id:string;symbol:string;wireSymbol?:string;inherited_from?:string|null;from:string;to:string;fromCardinality:'One'|'Optional'|'Many0'|'Many1';toCardinality:'One'|'Optional'|'Many0'|'Many1'};
export type UnionNodeSpec = {id:string;requireAll?:boolean;datasets?:string[];traits?:string[];optionalTraits?:string[]};
export type PivotOptions = {index:string;columns:string;values:string;max_rows?:number;max_columns:number;rank_columns?:'SumDescKeyAsc'|'WindowMeasureDescKeyAsc'|'FirstLastDeclineDescKeyAsc'};
export type ViewportContract = {default_limit:number;max_limit:number;has_overview?:boolean;business_pivot?:PivotOptions|null};
export type ViewportSlice = {limit:number;offset:number;mode?:'slice'|'overview';windowSize?:number;buckets?:number};
export type OverviewStat = {min:number|null;avg:number|null;max:number|null;count:number};
export type OverviewBucket = {
    bucket:number;
    count:number;
    first_pos:number;
    last_pos:number;
    axis?:Record<string,{first:unknown;last:unknown}>;
    metrics?:Record<string,OverviewStat>;
    first_index?:unknown;
    last_index?:unknown;
    series?:Record<string,OverviewStat>;
};
export type BoundaryTieContract = {limit:number;keys:string[];displayKeys:string[]};
export type BoundaryTieResult = {tied:boolean;rank:number;keys:string[]};
export type ResultKind='into_one'|'into_opt'|'into_scalar';
// This is the dependent query type passed to the model's semantic checker.
export type ProofReceipt={contractId:string;inputDigest:string;consumedStepIds:string[]};
export type ColumnEvidence = Readonly<{
    name:string; nullable:boolean; cardinality:number|null;
    entity:Readonly<{logical:string;primary:boolean}>|null;
    member:Readonly<{node:string;dataset:string;member:string;is_root:boolean;direct_member:boolean;required_node:boolean}>|null;
}>;
export type ModelShape = {ordering?:readonly import('./plan.ts').Ordering[];columns?:readonly ColumnEvidence[];element:Type;container:'table'|'option'|'viewport';minRows?:number;maxRows?:number;keyColumns?:readonly string[];pivot?:PivotOptions;pivotColumnBound?:number;pivotIndexBound?:number;viewport?:ViewportContract;boundaryTie?:BoundaryTieContract};
export type CheckedIntent = ModelShape & {resultKind?:ResultKind;sqlTemplate?:{sql:string;bindings:readonly unknown[]};plan:unknown;receipt:ProofReceipt;hasTotal?:boolean};
export type ResultColumn = {name:string;type:string;nullable:boolean};
export type Subset = {
    dataset:string;
    parent:string;
    predicate:{member:string;equals:string};
};
export type UnionSet = {
    id:string;
    all?:string;
    identityKeys?:string[];
    subjectKeys?:string[];
    subjectAttributes?:string[];
    referenceKeys?:string[];
    referenceTarget?:string;
    rowType?:string;
    names:string[];
    datasets:string[];
    members?:{dataset:string;traits?:[string,string][];fields:[string,string][];variants?:[string,[string,string][]][];domains?:[string,string[]][];constants?:[string,string][]}[];
    relations?:{symbol:string;peer:string;fromRole?:string;toRole?:string;description?:string;cardinality?:{from:string;to:string};members:{dataset:string;relation?:string;reversed?:boolean;absent?:boolean}[]}[];
};
export type PublishedQuantityUnit = {
    name:string;
    base:'Int'|'Float';
    quantity:string;
    scale:number;
    suffix?:string|null;
    multiplier?:number|null;
    operations:readonly string[];
};
export type NavigationBinding={anchor:string;peer:string;role:string;symbol:string;forward:boolean};
export type SurfaceExternal={name:string;logical:string;nullable:boolean;value?:unknown};
export type SurfaceDisplay={component:string;rows:number;columns:number;kind:string;series?:string};
export type Display=SurfaceDisplay;
export type SurfaceCheck=(ast:import('./syntax.ts').Node,environment:readonly SurfaceExternal[],origins:InputOrigin[],display?:SurfaceDisplay)=>{
    warnings?:readonly ModelDiagnostic[];
    validateDisplay:(display:SurfaceDisplay)=>CheckedIntent;
    shape:CheckedIntent;dependencies:string[];parameters:{name:string;field?:'start'|'end'|null;logical:string}[];references:{at:number;alias:string;dataset:string;member?:string|null}[];
};
export type ModelCheckPort = {
    queryInputs?(batch:{ast:import('./syntax.ts').Node;candidates:{name:string;terminal:string}[]}[]):[string[],string[]][];
    compileSurface?:SurfaceCheck;
    resolveNavigation?(anchors:string[],role:string):NavigationBinding[];
    unionFields?(spec:UnionNodeSpec):{fields:ReadonlyMap<string,boolean|null>;groupKeys:readonly string[];attributes:readonly string[]};
    contractId:string;
    implementationId:string;
    types?:Record<string,Type>;
    quantityTypes?:Readonly<Record<string,Type>>;
    defaultMaxRows?:number;
    supportsLiteralFalse?:boolean;
    identityLifts?:readonly IdentityLift[];
    castTargets?:ReadonlyMap<string, {
        sources:string[];
        dimensions:{name:string;type_name:string;wire_storage?:string}[];
        measures:{name:string;type_name:string}[];
    }>;
    datasets:Record<string,DatasetSymbol>;
    abstractDatasetUnions?:ReadonlyMap<string,UnionSet>;
    virtualSubDatasets?:ReadonlyMap<string,Subset>;
    relations?:Record<string,RelationSymbol>;
    inheritedRelations?:readonly RelationSymbol[];
};
/** Backend rows use the published column encoding; execution never re-plans the query. */
export type RemoteResult={candidateCount?:number;rows:SqlRow[];columns:ResultColumn[];max_rows?:number;pivot?:{index:unknown;cells:[unknown,unknown][]}[];overview?:OverviewBucket[];total?:number;boundaryTie?:BoundaryTieResult};
/** The adapter owns lowering, backend connections and execution. */
export type ModelExecutionPort={
    contractId:string;
    implementationId:string;
    execute(plan:unknown,parameters:unknown[],includeTotal?:boolean,viewport?:ViewportSlice):RemoteResult|Promise<RemoteResult>;
};
export function findDataset(model:ModelCheckPort,symbol:string):DatasetSymbol|undefined {
    if(Object.hasOwn(model.datasets,symbol))return model.datasets[symbol];
    return Object.values(model.datasets).find(dataset=>{
        const namespace=dataset.symbol.slice(0,dataset.symbol.lastIndexOf('::')+2);
        return namespace+dataset.id.replaceAll('-','_')===symbol;
    });
}
export type ModelPort=ModelCheckPort & ModelExecutionPort;
export function storage(t:Type):{type:string;nullable:boolean}{
    const nullable=t.kind==='option';let base=nullable?t.inner!:t;
    while(base.kind==='nominal')base=base.inner!;
    if(base.kind!=='scalar')throw Error('Model transport columns require logical scalars');
    const name=base.name!;
    const type=base.wireStorage??(name==='Instant'?'DateTimeUtc':name==='Duration'?'Int':name==='Rfc3339'?'DateTimeUtc':['TimeZone','LocalDate'].includes(name)?'String':name);
    return {type,nullable};
}

/** Structured backend diagnostics retain rule locations and temporary input subjects. */
export type ModelDiagnostic={message:string;locs?:ModelLocation[];code?:string;reason?:string;suggestion?:string;params?:Record<string,unknown>};
const MODEL_DIAG_MARKER='\n@model-diag ';
export function renderModelDiagnosticSuggestion(code:string|undefined,params:Record<string,unknown>|undefined,fallback?:string):string|undefined {
 if(fallback)return fallback;
 if(code==='remote-row-bound'){
  return `在同一个 query! 内把结果收口到有限视界。top_per 只限制组内行数，展示有序清单或图表滑窗用 order_by(...) |> fit_to_view()；业务排名用 order_by(...) |> top(n)（n <= ${MAX_TOP_ROWS}）；统计汇总用 group_by(...) / count()；多线趋势用 pivot（线数 <= ${MAX_PIVOT_COLUMNS}、点数 <= ${MAX_RESULT_ROWS}）`;
 }
 if(code==='multipath-connect-usage'){
  return '若仅需按目标条件筛选来源行，请改用 filter(exists(...))；若需按目标分组计数，请用 connect(deny_none(...)) 后按目标 group_by 并对来源完整键 count_distinct。';
 }
 if(code==='viewport-ordering'){
  return '在 fit_to_view() 前补充 order_by(...)，例如 order_by(asc($.name))';
 }
 return undefined;
}
export function parseModelDiagnostic(raw:string):{message:string;code?:string;reason?:string;suggestion?:string;params?:Record<string,unknown>}{
 const idx=raw.indexOf(MODEL_DIAG_MARKER);
 if(idx<0)return {message:raw};
 const message=raw.slice(0,idx);
 try{
  const meta=JSON.parse(raw.slice(idx+MODEL_DIAG_MARKER.length)) as Record<string,unknown>;
  const code=typeof meta.code==='string'&&meta.code?meta.code:undefined;
  const params=meta.params&&typeof meta.params==='object'&&!Array.isArray(meta.params)?meta.params as Record<string,unknown>:undefined;
  const rawSuggestion=typeof meta.suggestion==='string'&&meta.suggestion?meta.suggestion:undefined;
  return {
   message,
   code,
   reason:typeof meta.reason==='string'&&meta.reason?meta.reason:undefined,
   suggestion:renderModelDiagnosticSuggestion(code,params,rawSuggestion),
   ...(params?{params}:{}),
  };
 }catch{return {message};}
}
export function normalizeModelDiagnostic(d:ModelDiagnostic):ModelDiagnostic{
 const parsed=parseModelDiagnostic(d.message);
 const code=d.code??parsed.code;
 const params=d.params??parsed.params;
 return {
  ...d,
  message:parsed.message,
  code,
  reason:d.reason??parsed.reason,
  suggestion:renderModelDiagnosticSuggestion(code,params,d.suggestion??parsed.suggestion),
  ...(params?{params}:{}),
 };
}
export class ModelCheckFailure extends Error {
 readonly diagnostics:ModelDiagnostic[];
 constructor(diagnostics:ModelDiagnostic[]){
  const normalized=diagnostics.map(normalizeModelDiagnostic);
  super(normalized.map(d=>d.message).join('; ')||'Model query validation failed');
  this.diagnostics=normalized;
 }
}
