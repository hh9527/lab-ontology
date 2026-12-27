import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DiagnosticFailure,renderDiagnostics} from '../../query/src/diagnostics.ts';

const assets=['per_device','unattributed','total_active','device_count'];
const message='unknown type ic::CurrentAlarmCleared';
const suggestion='请使用 ic::AlarmCleared::Uncleared。';
const expression='ic::CurrentAlarmCleared::Uncleared';
const queries=assets.map((asset,i)=>`data ${asset} = query! {from(ic::CURRENT_ALARM as a) |> filter(a.cleared == ${expression}) |> top(${i+1})};`);
const source=queries.join('\r\n');
const errors=assets.map((asset,i)=>{
 const at=source.indexOf('query!',source.indexOf(queries[i]));
 const end=source.indexOf(';',at);
 return {at,end,asset,stage:'model',code:'model-capability',message,expression:source.slice(at,end)};
});

test('different query spans share one error without changing structured diagnostics',()=>{
 const before=structuredClone(errors);
 const failure=new DiagnosticFailure(source,errors);
 assert.equal(failure.message.split('## diagnostics\n')[1],
  `- L1:19 [per_device]、L2:21 [unattributed]、L3:21 [total_active]、L4:21 [device_count]: ${message}`);
 assert.deepEqual(errors,before);
 assert.deepEqual(failure.diagnostics,before);
});

test('structured unknown-type keeps each candidate with its own locations',()=>{
 const findings=errors.map((d,i)=>({...d,code:'unknown-type',message:'未发布类型 ic::CurrentAlarmCleared',
  reason:'当前模型未发布此类型。',expression,suggestion:i===1?'请核对 ic::AlarmSeverity。':suggestion}));
 const text=renderDiagnostics(source,findings);
 assert.equal(text.match(/未发布类型/g)?.length,2);
 assert.equal(text.match(/表达式：/g)?.length,2);
 assert.equal(text.match(/原因：/g)?.length,2);
 assert.equal(text.match(/修复建议：/g)?.length,2);
 assert.match(text,/L1:19 \[per_device\]、L3:21 \[total_active\]、L4:21 \[device_count\][\s\S]*请使用 ic::AlarmCleared::Uncleared。/);
 assert.match(text,/L2:21 \[unattributed\][\s\S]*请核对 ic::AlarmSeverity。/);
});

test('other errors, warnings, stages, reasons and suggestions stay separate',()=>{
 for(const delta of [{message:'unknown type Other'},{code:'other'},{reason:'different'},{stage:'type'},{suggestion}]){
  assert.equal(renderDiagnostics(source,[errors[0],{...errors[1],...delta}]).match(/^- L/gm)?.length,2);
 }
 for(const delta of [{severity:'warning'},{code:'other'},{message:'unknown typed query member'},{message:'unknown alias a'}]){
  assert.equal(renderDiagnostics(source,errors.map(d=>({...d,...delta}))).match(/^- L/gm)?.length,4);
 }
});

test('a repeated error beyond the receipt limit keeps its location and frees a slot',()=>{
 const others=Array.from({length:20},(_,i)=>({...errors[0],message:`other ${i}`}));
 const text=renderDiagnostics(source,[errors[0],errors[1],...others,errors[2]]);
 assert.equal(text.match(/^- L/gm)?.length,20);
 assert.match(text,/L3:21 \[total_active\]/);
 assert.match(text,/other 18\n/);
 assert.match(text,/另有 1 条错误/);
});
