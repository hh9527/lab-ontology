export type Node = {k:string;at:number;end?:number;sourceStart?:number;relationTerminal?:string;[key:string]:any};
export type Token = {text:string;at:number;kind:string};
export type ModelLocation={source:string;start:{offset:number;line?:number;column?:number};end:{offset:number;line?:number;column?:number}};
export type FaultDetails={end?:number;related?:ModelLocation[];code?:string;asset?:string;expression?:string;reason?:string;suggestion?:string;stage?:'syntax'|'type'|'model'|'runtime'};
export class Fault extends Error {
 at:number;line?:number;column?:number;details:FaultDetails;
 constructor(message:string,at:number,details:FaultDetails={}){super(message);this.at=at;this.details=details;}
 locate(source:string){if(this.line!==undefined)return this;const prefix=source.slice(0,this.at);this.line=prefix.split('\n').length;this.column=this.at-(prefix.lastIndexOf('\n')+1)+1;this.message='L'+this.line+':'+this.column+': '+this.message;return this;}
}
export function tokenize(source:string):Token[]{
 return scanTokens(source,0,false);
}
// A standalone macro parse must leave the rest of the host document untouched.
export function scanTokens(source:string,start:number,block:boolean):Token[]{
 let depth=0;
 const ts:Token[]=[];
 const re=/\s+|\/\/[^\n]*|"(?:\\.|[^"\\])*"|\d+(?:\.\d+)?|[A-Za-z_][A-Za-z_0-9]*|::|\|>|->|==|!=|<=|>=|&&|\|\||[{}()[\],;:.$?=<>!&+*/%-]/gy;
 let offset=start;
 while(offset<source.length){
  if(source[offset]==='/'&&source[offset+1]==='*'){
   const startAt=offset;
   let depth=1;
   offset+=2;
   while(offset<source.length&&depth>0){
    if(source[offset]==='/'&&source[offset+1]==='*'){depth++;offset+=2;}
    else if(source[offset]==='*'&&source[offset+1]==='/'){depth--;offset+=2;}
    else{offset++;}
   }
   if(depth>0)throw new Fault('Unterminated block comment',startAt,{code:'unterminated-comment',stage:'syntax',suggestion:'请补全缺失的块注释结束符 */。'});
   continue;
  }
  re.lastIndex=offset;
  const m=re.exec(source);
  if(!m){
   if(source[offset]==='"')throw new Fault('Unterminated string literal',offset,{code:'unterminated-string',stage:'syntax',suggestion:'请补全缺失的双引号 "，字符串不能直接换行；如需换行请使用 \\n。'});
   throw new Fault('Unexpected character',offset,{stage:'syntax'});
  }
  const text=m[0];
  offset=re.lastIndex;
  if(/^\s|^\/\//.test(text))continue;
  const kind=text[0]==='"'?'string':/^\d/.test(text)?'number':/^[A-Za-z_]/.test(text)?'id':'symbol';
  ts.push({text,at:m.index,kind});
  if(block){
   if(text==='{')depth++;
   if(text==='}'&&--depth===0)break;
  }
 }
 ts.push({text:'<eof>',at:offset,kind:'end'});
 return ts;
}
export function decodeString(t:Token):string{
 for(let i=1;i<t.text.length-1;i++){
  const ch=t.text.charCodeAt(i);
  if(ch===0x0a||ch===0x0d)throw new Fault('String literal cannot span multiple lines',t.at+i,{code:'multiline-string',end:t.at+t.text.length,stage:'syntax',suggestion:'字符串不能直接换行，请改写为单行，或在需要换行处使用 \\n。'});
  if(ch<0x20)throw new Fault('Unescaped control character in string literal',t.at+i,{code:'invalid-string-control',end:t.at+i+1,stage:'syntax',suggestion:'字符串中不能包含未转义的控制字符（如制表符请写 \\t，换行请写 \\n）。'});
 }
 try{return JSON.parse(t.text);}catch{
  let badAt=t.at;
  for(let i=1;i<t.text.length-1;i++){
   if(t.text[i]!=='\\')continue;
   const next=t.text[i+1];
   if(next&&'"\\/bfnrt'.includes(next)){i++;continue;}
   if(next==='u'&&/^[0-9a-fA-F]{4}$/.test(t.text.slice(i+2,i+6))){i+=5;continue;}
   badAt=t.at+i;break;
  }
  throw new Fault('Invalid escape sequence in string literal',badAt,{code:'invalid-string-escape',end:t.at+t.text.length,stage:'syntax',suggestion:'合法转义仅支持 \\"、\\\\、\\/、\\b、\\f、\\n、\\r、\\t 与 \\uXXXX（单引号 \' 无需转义）。'});
 }
}
export function decodeNumber(t:Token):number{
 const value=Number(t.text);
 if(!Number.isFinite(value))throw new Fault('Number literal is out of range',t.at,{code:'invalid-number',end:t.at+t.text.length,stage:'syntax'});
 return value;
}

export function cursor(ts:Token[],index=0){
 const state={pos:index};
 const peek=()=>ts[state.pos].text;
 const take=()=>ts[state.pos++];
 const is=(v:string)=>peek()===v;
 const eat=(v:string)=>is(v)?(take(),true):false;
 const need=(v:string)=>{if(!eat(v))throw new Fault('Expected '+v+', got '+peek(),ts[state.pos].at);};
 const ident=()=>{const t=take();if(t.kind!=='id')throw new Fault('Expected identifier',t.at);return t.text;};
 return {ts,state,peek,take,is,eat,need,ident};
}
export type Cursor=ReturnType<typeof cursor>;
