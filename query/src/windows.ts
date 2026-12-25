import type {Type} from './compiler.ts';
import {sharedTypes,semantic as timeSemantic} from './shared-types.ts';
const isRecord=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export class TimeWindowValidationError extends Error {}
export const TIME_WINDOW_UNITS=['Minute','Hour','Day','Week','Month','Quarter','Year'] as const;
const units=TIME_WINDOW_UNITS.map(unit=>unit.toLowerCase());
type Unit=Lowercase<(typeof TIME_WINDOW_UNITS)[number]>;
export type TimeWindowOptions={unit:Unit;count:number;mode:'complete'|'current'|'rolling'};
export function timeWindowOptions(raw:unknown):TimeWindowOptions {
 if(!isRecord(raw)||Object.keys(raw).some(k=>!['unit','count','mode'].includes(k)))throw new TimeWindowValidationError('time_windows options are {unit,count,mode}');
 if(typeof raw.unit!=='string'||!units.includes(raw.unit))throw new TimeWindowValidationError('time windows unit must be '+units.join('/'));
 if(!Number.isSafeInteger(raw.count)||Number(raw.count)<1||Number(raw.count)>50)throw new TimeWindowValidationError('time windows count must be 1..50');
 if(typeof raw.mode!=='string'||!['complete','current','rolling'].includes(String(raw.mode)))throw new TimeWindowValidationError('time windows mode must be complete/current/rolling');
 return raw as TimeWindowOptions;
}
export const timeUnits=[...TIME_WINDOW_UNITS];
export const windowModes=['Complete','Current','Rolling'];
export function enumOption(value:any,name:string,variants:string[],checking:boolean):string{
 const member=checking?value?.variant:value;
 if(checking&&(value?.[Symbol.for('dari.enum')]!==true||value.enum!==name)||!variants.includes(member))throw Error('Use '+name+'::'+variants.join(' / '+name+'::'));
 return member.toLowerCase();
}
export function windowOptions(value:any,checking:boolean){
 if(!value||typeof value!=='object')throw Error('time_windows requires {unit,count,mode}');
 return timeWindowOptions({...value,unit:enumOption(value.unit,'TimeUnit',timeUnits,checking),mode:enumOption(value.mode,'WindowMode',windowModes,checking)});
}

const scalar=(name:string):Type=>({kind:'scalar',name});
const schema=(fields:Record<string,Type>):Type=>({kind:'schema',fields});
export const windowFunctions={
 time_windows:{
   check(args:Type[],constants:unknown[]):Type{
    const timeRange:Type={kind:'range',name:'TimeRange',fields:{start:sharedTypes.Instant,end:sharedTypes.Instant}};
    if(args.length!==3||args[0].kind==='option'||timeSemantic(args[0])!=='Instant'||args[1].kind==='option'||args[1].name!=='TimeZone')throw Error('time_windows requires (Instant, TimeZone, {unit, count, mode})');
    windowOptions(constants[2],true);
    return {kind:'array',inner:schema({label:scalar('String'),zone:scalar('String'),start:sharedTypes.Instant,end:sharedTypes.Instant,range:timeRange})};
   },
 },
 time_window:{
   check(args:Type[],constants:unknown[]):Type{
    if(args.length!==3||args[0].kind==='option'||timeSemantic(args[0])!=='Instant'||args[1].kind==='option'||args[1].name!=='TimeZone')throw Error('time_window requires (Instant, TimeZone, {unit, count, mode})');
    windowOptions(constants[2],true);
    return {kind:'range',name:'TimeRange',fields:{start:sharedTypes.Instant,end:sharedTypes.Instant}};
   },
 },
};
