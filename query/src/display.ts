import type {CheckedIntent,Display} from './model.ts';
import {Fault,type Node} from './syntax.ts';

// Component limits consume only facts from the checked result, never the AST.
export function checkDisplay(site:Node,shape:Pick<CheckedIntent,'container'|'columns'|'pivot'|'pivotIndexBound'|'pivotColumnBound'|'maxRows'>,display:Display){
 const {component,rows,columns,kind,series}=display;
 const viewport=shape.container==='viewport';
 const bounded=(n:number|null|undefined,limit:number)=>n!=null&&Number.isSafeInteger(n)&&n>=0&&n<=limit;
 function reject(code:string,message:string,reason:string,suggestion:string):never{
  throw new Fault(message,site.at,{code,reason,suggestion,end:site.end});
 }
 if(kind==='pivot'){
  const pivot=shape.pivot;
  if(!pivot||!['Table','LineChart'].includes(component)||series||rows<1||columns<1||viewport&&component==='Table')
   throw new Fault('Invalid pivot display',site.at);
  const cap=Math.min(columns,pivot.max_columns);
  if(!(pivot.rank_columns&&pivot.max_columns<=cap)&&!bounded(shape.pivotColumnBound,cap))
   reject('pivot-column-bound',`Pivot requires a proven column bound within max_columns (${cap})`,'透视列可能超过组件容量。','请限制列键范围或使用 rank_columns 明确选列。');
  if(!viewport&&!bounded(shape.pivotIndexBound,rows))
   reject('pivot-index-bound','Pivot requires a proven index bound','完整透视结果需要可证明的索引行数上界。','请限制索引范围，或使用有界分桶。');
  return;
 }
 if(!['labels','data','nodes'].includes(kind)||rows<1||columns<1)throw new Fault('Invalid display requirement',site.at);
 if(viewport&&kind==='labels')reject('label-table-viewport','Display label table must be a bounded Table (use top(N)), not a Viewport (fit_to_view())','外部视口只包含部分标签，不能保证查找结果完整。','请使用有界 Table，或从组件自身的 data 读取标签。');
 if(viewport?kind!=='data':!bounded(shape.maxRows,rows))reject('presentation-bound',`${component} input ${kind} requires a proven bound <= ${rows}`,'模型未证明结果能完整放入该组件。','请聚合或限制结果行数。可分页的主数据也可以使用 fit_to_view()。');
 if(series==null)return;
 if(kind!=='data'||!['LineChart','AreaChart'].includes(component))throw new Fault('Invalid display series',site.at);
 const column=shape.columns?.find(c=>c.name===series);
 if(!column)reject('unknown-series-column',`Unknown series column ${series}`,'展示序列必须来自查询输出。','请指定 project 中的列名。');
 if(viewport)reject('viewport-long-table-series',`${component} with fit_to_view() does not support long-table series (${series})`,'按行切分长表视口会截断部分序列。','请先按时间和序列聚合，再使用 pivot 和 fit_to_view()。');
 if(component==='LineChart'&&!bounded(shape.maxRows,columns)&&!bounded(column.cardinality,columns))
  reject('line-series-bound',`LineChart requires a proven series bound <= ${columns}`,`长表序列键 $.${series} 缺少满足图表容量的上界证明。`,'显式限制序列键，或按时间和序列聚合后使用 pivot 和 fit_to_view({columns: ...})。');
}
