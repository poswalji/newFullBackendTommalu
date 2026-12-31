const test=require('node:test'), assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
test('rider gets distinct meal and packing details, only actionable cash in pending total',async()=>{
  const find=rows=>({find(query){
    assert.equal(query.assignedTo,'rider');
    return {populate(){return this},sort(){return this},lean(){return rows}};
  }});
  const daily={_id:'o',status:'Confirmed',paymentMethod:'cash_on_delivery',paymentStatus:'pending',customerPhone:'123',finalPrice:198,metadata:{isHomemade:true,mealType:'Dinner',plates:2,thaliName:'Regular Thali'}};
  const modules={
    '../services/mealRoute':require('../services/mealRoute'),
    '../utils/asyncHandler':fn=>fn,
    '../models/orderSchema':find([daily,{...daily,_id:'p',paymentStatus:'paid'},{...daily,_id:'z',finalPrice:0}]),
    '../models/homemadeFood':{HomemadeFoodOrder:find([])},
    '../models/dailyDeliverySchema':find([{_id:'t',quantity:3,slot:'lunch',status:'assigned',planName:'Monthly',rotiPreference:'No ghee'}]),
    '../services/deliveryRouting':{dayRange:()=>({}),closed:()=>false},
    '../services/tiffinDeliveryService':{getIndianDateString:()=>'',refreshToday:async()=>{}}
  };
  const api={};
  vm.runInNewContext(fs.readFileSync(require.resolve('../controllers/orderController'),'utf8'),{exports:api,require:k=>modules[k]||{},console});
  let result;
  await api.getDeliveryOrders({deliveryBoy:{_id:'rider'},query:{}},{status(){return this},json(data){result=data}});
  const rows=Object.values(result.data).flat(),sub=rows.find(o=>o.deliveryType==='tiffin'),order=rows.find(o=>o.id==='o');
  assert.equal(sub.quantity,3);assert.equal(sub.rotiPreference,'No ghee');assert.equal(sub.collectionAmount,0);
  assert.equal(order.items[0].quantity,2);assert.equal(order.phone,'123');assert.equal(order.timeSlot,'dinner');
  assert.equal(result.financials.cashPending,198);assert.equal(result.financials.codPendingCount,1);
});

test('one physical stop per matching address within an area and shift, preserving separate orders',()=>{
  const route=require('../services/mealRoute');
  const rows=[
    ['t','Achrol','lunch','PG 2',1],['r','achrol','lunch',' PG  2 ',0],
    ['x','Achrol','lunch','PG 1',2],['y','Achrol','dinner','PG 2',5],
    ['z','NIMS','lunch','PG 2',1],['a','NIMS','lunch','',0],['b','NIMS','lunch','',0]
  ].map(([id,area,timeSlot,street,deliverySequence])=>({id,area,timeSlot,address:{street},deliverySequence}));
  const stops=list=>route(list).map(o=>[o.id,o.stopNumber]);
  const expected=[['t',1],['r',1],['x',2],['y',1],['z',1],['a',2],['b',3]];
  assert.deepEqual(stops(rows),expected);
  assert.deepEqual(stops(rows.reverse().map(({address,...o})=>({...o,deliveryAddress:address}))),expected);
});
