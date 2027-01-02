const test = require('node:test');
const assert = require('node:assert/strict');
const report = require('../services/dashboardSales');
const day='2027-01-02';
const range=require('../services/adminSales').dateFilter({startDate:day,endDate:day}).createdAt;
const now=range.$gte, before=new Date(+now-1);
const plan={_id:'p',price:2100,planType:'lunch',duration:30,quantity:1,createdAt:before,paymentStatus:'paid'};
const meal={subscriptionId:'p',dateString:day,status:'delivered',slot:'lunch',quantity:1};
const order={createdAt:now,finalPrice:99,status:'Delivered',paymentStatus:'paid'};
const run=(orders=[],meals=[],plans=[])=>report(orders,meals,plans,day,range);

test('regular and delivered tiffin sales with no repeated collection',()=>{
  const s=run([order],[meal,meal],[plan]);
  assert.deepEqual([s.regularOrderSales,s.tiffinSales,s.totalSales,s.totalCollection],[99,70,169,99]);
});
test('advance and partial payments count separately without meals',()=>{
  const s=run([{...order,status:'pending'}],[],[{...plan,createdAt:now},
    {...plan,_id:'q',createdAt:now,paymentStatus:'partial',amountReceived:500}]);
  assert.equal(s.totalSales,0); assert.equal(s.totalCollection,2699);
});
test('both slots, quantity and excluded statuses',()=>{
  const s=run([], [{...meal,quantity:2},{...meal,slot:'dinner',quantity:1}],
    [{...plan,price:8400,quantity:2,planType:'both'}]);
  assert.equal(s.tiffinSales,210); assert.equal(s.deliveredTiffinMeals,3);
  for(const status of ['failed','pending','skipped','cancelled','assigned','scheduled','out_for_delivery'])
    assert.equal(run([],[{...meal,status}],[plan]).tiffinSales,0);
});
test('IST boundary and COD from yesterday, prepayment collected yesterday',()=>{
  const s=run([{...order,createdAt:before,deliveredTime:now,paymentMethod:'cash_on_delivery'},
    {...order,createdAt:before,deliveredTime:now,paymentMethod:'online'}],
    [{...meal,deliveredAt:range.$lt}],[plan]);
  assert.equal(s.totalSales,198); assert.equal(s.totalCollection,99);
});
test('discounted plan rounds once, payment and order exclusions',()=>{
  const s=run([{...order,refundAmount:20},{...order,paymentStatus:'refunded'},
    {...order,isSubscription:true},{...order,status:'Cancelled'},{...order,metadata:{isSubscription:true}}],
    [meal],[{...plan,price:2099}]);
  assert.equal(s.totalSales,148.97);assert.equal(s.totalCollection,79);
});
test('missing plan raises warning and no estimated revenue',()=>{
  const s=run([],[meal]);assert.equal(s.unpricedStops,1);assert.equal(s.totalSales,0);
});
