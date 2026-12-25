import {cursor,scanTokens,decodeNumber,decodeString,Fault,type Cursor,type Node} from './syntax.ts';

type TreeReader=(input:Cursor,expr:()=>Node)=>Node;
type Macros={query?:(start:number)=>Node;tree?:TreeReader};

// Offsets are absolute UTF-16 indices. end points just past the closing brace.
// Hosts that already lexed the document can share tokens without sharing a cursor.
export function parseQuery(source:string,start:number,host?:{tokens:Cursor['ts'];index:number;tree?:TreeReader}):{node:Node;end:number}{
 if(!Number.isInteger(start)||start<0||start>=source.length)throw new Fault('Expected query!',start);
 const input=host?cursor(host.tokens,host.index):cursor(scanTokens(source,start,true));
 const {ts,state,need}=input;
 if(ts[state.pos]?.at!==start)throw new Fault('Expected query!',start);
 need('query');need('!');
 const node=expressions(input,{tree:host?.tree}).query(start);
 const end=ts[state.pos-1].at+1;
 return {node:{...node,sourceStart:start,end},end};
}

export function expressions(input:Cursor,macros:Macros={}){
 const {ts,state,peek,take,is,eat,need,ident}=input;
 let inExistsArgs=false;
 const object=()=>{
  const at=ts[state.pos].at;need('{');
  const fields:Node[]=[];
  while(!is('}')){
   const t=take();
   if(!['id','string'].includes(t.kind))throw new Fault('Expected field name',t.at);
   const name=t.kind==='string'?decodeString(t):t.text;
   if(is('='))throw new Fault('Object fields use ":" after '+t.text,ts[state.pos].at,{
    code:'object-field-colon',stage:'syntax',end:ts[state.pos].at+1,
    suggestion:'将对象字段 '+t.text+' = ... 改成 '+t.text+': ...。组件属性保留等号，例如 Table(data = rows, spec = {columns: [...]})。'
   });
   const keyEnd=t.at+t.text.length;
   const value=eat(':')?expr():{k:'ref',path:[name],at:t.at,end:keyEnd};
   fields.push({k:'field',name,value,keyEnd,at:t.at});
   if(!eat(','))break;
  }
  need('}');return{k:'object',fields,at};
 };
 const list=(end:string,read:()=>Node)=>{const items:Node[]=[];while(!is(end)){items.push(read());if(!eat(','))break;}need(end);return items;};
 const precedence:Record<string,number>={'||':1,'&&':2,'==':3,'!=':3,'in':3,'not_in':3,'<':4,'>':4,'<=':4,'>=':4,'+':5,'-':5,'*':6,'/':6,'%':6};
 function expr(min=0,plan=false):Node{
  let n=atom();
  while(true){
   if(precedence[peek()]!==undefined&&precedence[peek()]>=min){
    const op=take().text;
    n={k:'binary',op,left:n,right:expr(precedence[op]+1),at:n.at,sourceStart:n.sourceStart??n.at};
    continue;
   }
   if(min!==0||!is('|>')||ts[state.pos+2]?.text!=='(')break;
   const next=ts[state.pos+1].text;
   if(next==='and'||next==='not'){
    const suggestion=next==='and'?'将 `(a) |> and(b)` 改为 `(a) && (b)`。':'将 `(a) |> not()` 改为 `!(a)`。';
    throw new Fault('Boolean operator '+next+' cannot be used after |>',ts[state.pos].at,{
     code:'boolean-pipeline',end:ts[state.pos+1].at+next.length,suggestion
    });
   }
   if(!['unwrap_or','or'].includes(next)&&(plan||n.k!=='ref'||!['into_opt','into_one'].includes(next)))break;
   take();const operator=take();need('(');
   const args=list(')',()=>expr());
   if(['into_opt','into_one'].includes(operator.text)){
    if(args.length)throw new Fault(operator.text+' accepts no arguments',operator.at);
    n={k:'call',name:operator.text,args:[n],at:operator.at,sourceStart:n.sourceStart??n.at};
    continue;
   }
   if(args.length!==1)throw new Fault(operator.text+' requires one fallback after |>',operator.at);
   n={k:'call',name:operator.text,args:[n,args[0]],at:operator.at,sourceStart:n.sourceStart??n.at};
  }
  n.end??=ts[state.pos-1].at+ts[state.pos-1].text.length;
  return n;
 }
 function pipelineExpr(plan=false):Node{
  const start=expr(0,plan),steps:Node[]=[];
  while(eat('|>')){
   const step=expr();
   if(step.k!=='call')throw new Fault('Pipeline step requires a built-in operation',step.at);
   steps.push(step);
  }
  if(!steps.length)return start;
  return {k:'pipeline',start,steps,at:start.at,sourceStart:start.sourceStart??start.at,end:ts[state.pos-1].at+ts[state.pos-1].text.length};
 }
 function bindingArg():Node{
  const value=expr();
  if(eat('as')){
   const nameAt=ts[state.pos].at,name=ident();
   return {k:'bind',value,name,nameAt,at:value.at,sourceStart:value.sourceStart??value.at,end:ts[state.pos-1].at+ts[state.pos-1].text.length};
  }
  return value;
 }
 function atom():Node{
  const start=ts[state.pos].at;
  let value=primary();
  while(is('.')||is('->')){
   if(eat('->')){
    const arrow=ts[state.pos-1],roleAt=ts[state.pos].at,role=ident();
    value={k:'nav',base:value,role,roleAt,at:arrow.at,sourceStart:start,end:ts[state.pos-1].at+ts[state.pos-1].text.length};
    continue;
   }
   take();
   const member=take();
   if(member.kind!=='id')throw new Fault('Expected field or postfix macro name',member.at);
   if(eat('!')){
    if(member.text==='as')throw new Fault('.as!() has been removed; bind nodes directly with "... as name" in from/connect/exists',member.at,{
     code:'removed-as-postfix',
     suggestion:'在 from(Dataset as x)、connect(x->role as y) 或 exists(x->role as y, ...) 中用 as 绑定图节点，project 后直接用 $.列名。'
    });
    if(!['lookup','convert'].includes(member.text))throw new Fault('Unknown postfix macro '+member.text,member.at);
    need('(');
    value={k:'call',name:member.text==='convert'?'convert!':member.text,args:[value,...list(')',()=>expr())],at:member.at};
   }else{
    value={k:'field',base:value,field:member.text,at:member.at};
   }
  }
  value.sourceStart??=start;
  value.end??=ts[state.pos-1].at+ts[state.pos-1].text.length;
  return value;
 }
 function primary():Node{const value=primaryValue();value.end??=ts[state.pos-1].at+ts[state.pos-1].text.length;return value;}
 function unionArguments(allowPipelineBranches=false):Node[]{
  const symbol=():Node=>{
   const at=ts[state.pos].at;
   let name=ident();
   while(eat('::'))name+='::'+ident();
   return {k:'ref',path:[name],at,end:ts[state.pos-1].at+ts[state.pos-1].text.length};
  };
  const base=symbol(),traits:Node[]=[];
  while(eat('+')){
   const optional=eat('?');
   traits.push({...symbol(),optional});
  }
  need(',');
  let selection:Node;
  if(allowPipelineBranches&&is('[')){
   const arrAt=take().at;
   const items=list(']',()=>pipelineExpr(true));
   let node:Node={k:'array',items,at:arrAt,end:ts[state.pos-1].at+ts[state.pos-1].text.length};
   if(eat('as')){
    const nameAt=ts[state.pos].at,name=ident();
    node={k:'bind',value:node,name,nameAt,at:arrAt,end:ts[state.pos-1].at+ts[state.pos-1].text.length};
   }
   selection=node;
  }else{
   selection=bindingArg();
  }
  eat(',');need(')');
  return [{...base,traits},selection];
 }
 function primaryValue():Node{
  const t=ts[state.pos];
  if(macros.query && t.text==='query' && ts[state.pos+1]?.text==='!')return macros.query(t.at);
  if(eat('$')){
   if(eat('->')){
    const arrow=ts[state.pos-1],roleAt=ts[state.pos].at,role=ident();
    return{k:'nav',base:{k:'current',at:t.at,end:t.at+1},role,roleAt,at:arrow.at,sourceStart:t.at};
   }
   need('.');
   const segment=()=>{
    const key=ident();
    return key+(eat('?')?'?':'');
   };
   const path=[segment()];
   while(is('.')&&ts[state.pos+2]?.text!=='!'){
    take();
    path.push(segment());
   }
   return{k:'projection',path,at:t.at};
  }
  if(eat('-')||eat('!'))return{k:'unary',op:t.text,value:atom(),at:t.at};
  if(t.kind==='string'||t.kind==='number'){
   take();
   return{k:'literal',value:t.kind==='string'?decodeString(t):decodeNumber(t),literal:t.kind==='number'?(t.text.includes('.')?'Float':'Int'):'String',at:t.at};
  }
  if(eat('True'))return{k:'literal',value:true,literal:'Bool',at:t.at};
  if(eat('False'))return{k:'literal',value:false,literal:'Bool',at:t.at};
  if(eat('None'))return{k:'literal',value:null,literal:'None',at:t.at};
  if(is('{'))return object();
  if(eat('['))return{k:'array',items:list(']',()=>expr()),at:t.at};
  if(eat('(')){
   const v=expr();
   need(')');
   return v;
  }
  if(eat('do')){
   need('{');
   const bindings:Node[]=[];
   while(eat('let')){
    const at=ts[state.pos].at,name=ident();
    need('=');
    const value=expr();
    need(';');
    bindings.push({k:'let',name,value,at});
   }
   const result=expr();
   eat(';');
   need('}');
   return{k:'do',bindings,result,at:t.at};
  }
  let name=ident();
  while(eat('::'))name+='::'+ident();
  if((name==='query'||name==='query_remote')&&is('{'))throw new Fault('Use query! { ... } for model acquisition',t.at);
  if(eat('!')){
   if(['lookup','from_union','union_all','convert'].includes(name)){
    need('(');
    return{k:'call',name:name==='lookup'?name:name+'!',args:name==='lookup'||name==='convert'?list(')',()=>expr()):unionArguments(name==='union_all'),at:t.at};
   }
   if(['from','connect','exists'].includes(name))throw new Fault(name+' does not use !; write '+name+'(...)',t.at,{code:'unexpected-bang',suggestion:'去掉 !，直接写 '+name+'(...)'});
   if(name==='query')return query(t.at);
   if(name==='query_remote')throw new Fault('query_remote! has been renamed to query!; use query! { ... }',t.at,{code:'renamed-query-macro',suggestion:'将 query_remote! { ... } 改为 query! { ... }。'});
   if(name==='context'){
    const selection=object();
    return{k:'context',fields:selection.fields,at:t.at};
   }
   if(name==='time_context'||name==='tz_context')throw new Fault('Use context! { now: Context::Now, tz: Context::ClientTz }',t.at);
   if(name==='tree'){
    need('{');
    if(!macros.tree)throw new Fault('Unknown macro tree',t.at);
    const root=macros.tree(input,expr);
    need('}');
    return{k:'tree',root,at:t.at};
   }
   throw new Fault('Unknown macro '+name,t.at);
  }
  if(['context','time_context','query','query_remote'].includes(name)&&is('('))throw new Fault('Use '+(name!=='query'&&name!=='query_remote'?'context! { now: Context::Now }':'query! { ... }')+' for acquisition',t.at,{code:'missing-macro-bang',suggestion:name==='query'||name==='query_remote'?'数据查询使用花括号宏 syntax：data rows = query! { from(DATASET as x) |> ... };':'上下文使用花括号宏 syntax：data ctx = context! { now: Context::Now, tz: Context::ClientTz };'});
  if(['unwrap_or','or'].includes(name)&&is('('))throw new Fault('Use value |> '+name+'(fallback)',t.at,{code:'pipeline-fallback-syntax',reason:name+' 是管道后置运算符，不能按双参函数调用。',suggestion:'请改为管道写法：(expr |> '+name+'(fallback))，例如 ($.rate |> unwrap_or(Percent(0.0)))。'});
  if(name==='cast_as'&&is('('))throw new Fault('Use union_all!(Type, [branches]) to align branches',t.at,{code:'removed-cast-as',reason:'cast_as(...) 已被统一联合写法替代。',suggestion:'请改用 union_all!(Type, [from(A as a) |> ..., from(B as b) |> ...]) 对齐多个分支。'});
  if(eat('(')){
   if(['from','connect','exists'].includes(name)){
    const prev=inExistsArgs;
    inExistsArgs=name==='exists';
    try{
     return{k:'call',name,args:list(')',bindingArg),at:t.at};
    }finally{
     inExistsArgs=prev;
    }
   }
   if(['allow_none','deny_none'].includes(name))return{k:'call',name,args:list(')',()=>{
    const inner=expr();
    if(is('as')){
     if(inExistsArgs)throw new Fault('exists does not take '+name+'(...); write exists(x->role as peer, ...)',ts[state.pos].at,{code:'exists-policy-unsupported',suggestion:'exists(...) 是存在性半连接，不需要 deny_none/allow_none 修饰；去掉 '+name+'(...)，直接写 exists(x->role as alias, ...)。'});
     throw new Fault('Put "as ident" outside '+name+'(...), e.g. connect('+name+'(x->role) as peer)',ts[state.pos].at,{code:'as-inside-policy',suggestion:'把 as 绑定写在 '+name+'(...) 外面：connect('+name+'(x->role) as alias)'});
    }
    return inner;
   }),at:t.at};
   if(name==='pair')return{k:'call',name,args:list(')',()=>pipelineExpr(true)),at:t.at};
   return{k:'call',name,args:list(')',()=>expr()),at:t.at};
  }
  const path:any[]=[name];
  while(true){
   if((is('.')&&ts[state.pos+2]?.text==='!')||is('->'))break;
   else if(eat('.'))path.push(ident());
   else if(is('[')&&ts[state.pos+1]?.kind==='number'&&ts[state.pos+2]?.text===']'){
    take();
    const key=take();
    if(key.kind!=='number'||!Number.isSafeInteger(Number(key.text)))throw new Fault('Array index must be a static nonnegative integer',key.at);
    path.push(Number(key.text));
    need(']');
   }
   else break;
  }
  return{k:'ref',path,at:t.at};
 }
 function query(at:number):Node{
  need('{');
  if(is('let'))throw new Fault('let is no longer allowed inside query!',ts[state.pos].at,{code:'removed-query-let',suggestion:'query! 内不再使用 let；图节点用 from(... as x) / connect(x->role as y) / exists(x->role as y, ...) 绑定，project 后使用 $.列名，可复用的子查询提到顶层 data 声明。'});
  const body=pipelineExpr(true);
  eat(';');
  if(is('let'))throw new Fault('let is no longer allowed inside query!',ts[state.pos].at,{code:'removed-query-let'});
  need('}');
  if(body.k==='pipeline')return{k:'query',bindings:[],start:body.start,steps:body.steps,at};
  return{k:'query',bindings:[],start:body,steps:[],at};
 }
 return {expr,query};
}
