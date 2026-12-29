const test=require('node:test');
const assert=require('node:assert/strict');
const {publicPlan}=require('../services/mealDisplay');
test('public plans calculate each meal and replace stale timing and price labels',()=>{
  const features=['🔒 30 Days @ ₹99/meal (Price Locked)','⏰ Fixed Delivery (12:30–2:30 PM)',
    '⚡ Effective ₹66/meal','💰 ₹99 × 60 Meals = ₹5940','Sunday Special'];
  const lunch=publicPlan({planType:'lunch',price:2099,features});
  assert.deepEqual(lunch.features,['30 meals · ₹69.97 per meal','Lunch 11:30 AM–2:00 PM','Sunday Special']);
  const both=publicPlan({planType:'both',duration:30,price:3999,features});
  assert.deepEqual(both.features,['60 meals · ₹66.65 per meal','Lunch 11:30 AM–2:00 PM','Dinner 7:30–10:00 PM','Sunday Special']);
  assert.deepEqual(publicPlan({planType:'dinner',duration:7,price:599}).features,
    ['7 meals · ₹85.57 per meal','Dinner 7:30–10:00 PM']);
  assert.equal(features.length,5);
});
