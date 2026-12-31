// Run with node --test tests/mealCheckout.node.cjs. No database or gateway credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const { priceMeal, capturedPayment } = require('../services/mealPricing');
const refs = { regularItem: {_id:'r'}, paneerItem: {_id:'p'}, dailyItem: {_id:'d'} };
const menu = { thalis: { regular: {price:99}, paneerSpecial: {price:199,isAvailable:true} } };
const regular = {slot:'Lunch', thaliType:'regular', quantity:1};
const paneer = {...regular, thaliType:'paneerSpecial'};
function quote(lines, hour=12, data=menu) {
    return priceMeal(data, refs, {lines, slot: lines[0].slot,
        quantity: lines.reduce((n,i) => n + i.quantity, 0)}, {getHours:()=>hour});
}
test('mixed thalis retain both items and prices in either order', () => {
    for (const lines of [[regular,paneer],[paneer,regular]]) {
        const q = quote(lines);
        assert.equal(q.subtotal,298);
        assert.deepEqual(q.items.map(i => i.itemPrice).sort(),[199,99]);
    }
});
test('extras are line totals, not multiplied twice', () => {
    assert.equal(quote([{...regular,extraRotiCount:1}]).subtotal,109);
    assert.equal(quote([{...regular,quantity:2,extraRotiCount:3}]).subtotal,228);
});
test('delivery cutoffs are inclusive in Indian time', () => {
    const dinner = {...regular,slot:'Dinner'};
    for (const [line, hour] of [[regular,13],[dinner,21]]) {
        assert.equal(quote([line],hour-1).deliveryCharge,0);
        assert.equal(quote([line],hour).deliveryCharge,30);
    }
});
test('reject incompatible items', () => {
    for (const change of [{quantity:-1},{quantity:0.5},{slot:'Dinner'},{extraRotiCount:-1},{thaliType:'old'}])
        assert.throws(()=>quote([regular,{...regular,...change}]));
    assert.throws(()=>quote([paneer],12,{}));
});
test('Sunday uses the Sunday menu', () => {
    const sunday = {dayOfWeek:'Sunday',sundayMenu:{lunchPrice:120}};
    assert.equal(quote([{...regular,thaliType:'sundayLunch'}],12,sunday).subtotal,120);
    assert.throws(()=>quote([regular],12,sunday));
});
test('only captured, unrefunded INR payment for this order and exact amount qualifies', () => {
    const paid = {order_id:'g',currency:'INR',amount:29800,status:'captured'};
    for(const change of [{amount:19800},{currency:'USD'},{status:'authorized'},{order_id:'other'},{amount_refunded:100}])
        assert.equal(capturedPayment([{...paid,...change}],'g',29800),undefined);
    assert.equal(capturedPayment([paid],'g',29800),paid);
});

test('prepare, capture, retry after failed write, replay and COD', async () => {
    const vm = require('node:vm');
    const fs = require('node:fs');
    const docs = new Map(), orders = [], payments = [];
    let fail = true;
    class Doc {
        constructor(data) { Object.assign(this, data); this._id ||= 'doc'; }
        async validate() {}
    }
    class Checkout extends Doc {
        static async findById(key) { return docs.get(key); }
        static async updateOne(filter, update) {
            Object.assign(docs.get(filter._id),update.$set);
            return {modifiedCount:1};
        }
        static async create([data]) { docs.set(data._id,data); }
        async save() { docs.set(this._id,this); }
    }
    class Order extends Doc { async save() { orders.push(this); } }
    class Payment extends Doc {
        async save() {
            if (fail) throw Error('temporary outage');
            payments.push(this);
        }
    }
    const gateway = { orders: {
        create: async data => { assert.equal(data.amount,29800); return {id:'g'}; },
        fetchPayments: async () => ({items:[{order_id:'g',amount:29800,id:'paid',status:'captured',currency:'INR'}]})
    }};
    const lookup = {findOne:async()=>({_id:'food'})};
    const mocks = {
        '../models/user':{updateOne:async()=>{} },
        '../services/orderReceipt':{schedule:()=>{} },
        '../services/mealDisplay':require('../services/mealDisplay'),
        '../services/deliveryRouting':{routeOrder:async()=>({area:'Test',assignedTo:null})},
        mongoose: {Types:{ObjectId:class {}},startSession:async()=>({withTransaction:fn=>fn(),endSession:async()=>{}})},
        '../utils/asyncHandler':fn=>fn, '../utils/appError': Error,
        '../models/dailyMenu':{findOne:async()=>({...menu,_id:'menu'}),updateOne:async()=>{}},
        '../models/store':lookup,'../models/menuItems':lookup,'../models/deliveryBoy':lookup,
        '../models/mealCheckout':Checkout,'../models/orderSchema':Order,'../models/payment':Payment,
        '../services/mealPricing':{priceMeal,capturedPayment},
        './razorpayController':{getRazorpayClient:()=>gateway},
        '../utils/emailService':{sendHomemadeFoodOrderNotification:async()=>{}}
    };
    const handlers = {};
    const source = fs.readFileSync(require.resolve('../controllers/dailyMenuController'),'utf8');
    vm.runInNewContext(source, {exports:handlers, require:key=>mocks[key] || {}, setTimeout:()=>{},
        Date: class extends Date {getHours(){return 12;}}});
    const body = {idempotencyKey:'checkout-key-for-test', expectedPaise:29800,
        customerName:'Test', mobileNumber:'0000000000', area:'Test',customAddress:'Test',
        lines:[regular,paneer],quantity:2,slot:'Lunch',itemsTotal:298,deliveryCharge:0};
    const call = (data, prepareMeal=false, user={_id:'buyer'}) => handlers.placeOrder({body:{...data},prepareMeal,user},
        {status(){return this;},json:value=>value},error=>{throw error;});
    for (const prepare of [true,false])
        await assert.rejects(call({...body,userId:'buyer'},prepare,null),/Sign in/);
    assert.equal(docs.size,0);
    assert.equal((await call({...body,expectedPaise:19800},true)).quote.finalPrice,298);
    assert.equal((await call(body,true)).order_id,'g');
    const retry = {idempotencyKey:body.idempotencyKey,razorpayOrderId:'g'};
    await assert.rejects(call(retry,false,null),/Sign in/);
    await assert.rejects(call(retry,false,{_id:'someone-else'}),/original payment/);
    await assert.rejects(call(retry),/temporary outage/);
    assert.equal(orders.length,0);
    fail = false;
    await call(retry);
    await call(retry);
    assert.equal(orders.length,1);
    assert.equal(orders[0].paymentStatus,'paid');
    assert.equal(payments.length,1);
    assert.equal(payments[0].amount,298);
    const cod = {...body,idempotencyKey:'checkout-key-for-cod'};
    await call(cod);
    await call(cod);
    assert.equal(orders.length,2);
    assert.ok(orders.every(order => order.userId === 'buyer'));
    assert.equal(orders[1].paymentStatus,'pending');
    assert.equal(payments.length,1);
});

