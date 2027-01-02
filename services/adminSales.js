// Monetary fields are rupees. Use the saved discount, never today's coupon rules.
const money = n => Math.round(Number(n || 0) * 100) / 100;
function bill(order) {
    const promoCode = order.promoCode?.trim().toUpperCase() || null;
    const discount = money(order.discount);
    const tokenDiscount = money(order.tokenDiscount ?? Math.min(discount,(order.tokensUsed || 0) / 10));
    const remaining = money(Math.max(0, discount - tokenDiscount));
    const couponDiscount = promoCode ? (order.discount == null && order.couponDiscount == null
        ? null : money(order.couponDiscount ?? remaining)) : 0;
    const otherDiscount = money(Math.max(0, remaining - (couponDiscount || 0)));
    const subtotal = order.items?.length
        ? order.items.reduce((sum,i)=>sum+i.quantity*i.itemPrice,0)
        : order.totalAmount ?? (order.finalAmount ?? order.finalPrice ?? 0) + discount - (order.deliveryCharge || 0);
    return { promoCode, discount, couponDiscount, tokenDiscount, otherDiscount,
        itemsSubtotal:money(subtotal), tokensUsed:order.tokensUsed || 0, cashHandover:order.cashHandover };
}

function dateFilter({startDate,endDate}) {
    const filter = {};
    for (const [field,value] of [['$gte',startDate],['$lt',endDate]]) {
        if (!value) continue;
        const date = new Date(value + 'T00:00:00.000Z');
        if (!Number.isFinite(+date) || date.toISOString().slice(0,10) !== value)
            throw Object.assign(new Error('Invalid report date'),{statusCode:400});
        filter[field] = new Date(+date - 19800000 + (field === '$lt' ? 86400000 : 0));
    }
    if (filter.$gte >= filter.$lt) throw Object.assign(new Error('Invalid date range'),{statusCode:400});
    return Object.keys(filter).length ? {createdAt:filter} : {};
}

const mealScope = { $or:[{'metadata.isHomemade':true},{source:'whatsapp_manual'}] };
function combined(filter, Legacy, legacyFilter) {
    return [
        {$match:filter},
        {$unionWith:{coll:Legacy.collection.name,pipeline:[
            {$match:legacyFilter},{$set:{legacy:true,finalPrice:{$ifNull:['$finalAmount','$totalAmount']}}}
        ]}}
    ];
}

async function report(Order,Legacy,query) {
    const DailyDelivery = require('../models/dailyDeliverySchema');
    const Subscription = require('../models/subscriptionSchema');
    const dates = dateFilter(query);
    const range = dates.createdAt || {};
    const match = {isSubscription:{$ne:true},'metadata.isSubscription':{$ne:true},
        paymentStatus:{$nin:['refunded','failed']},
        status:{$nin:['Cancelled','Rejected','cancelled','rejected','failed','payment_failed','refund_completed','refund_initiated']}};
    const filter = field => dates.createdAt ? {...match,$or:[dates,{[field]:range}]} : match;
    const dayRange = {};
    if (query.startDate) dayRange.$gte = query.startDate;
    if (query.endDate) dayRange.$lte = query.endDate;
    const deliveryFilter = dates.createdAt ? {$or:[{deliveredAt:range},{deliveredAt:null,dateString:dayRange}]} : {};
    const [orders, deliveries] = await Promise.all([
        Order.aggregate([
            ...combined({$and:[filter('deliveredTime'), mealScope]},Legacy,filter('deliveredAt')),
            {$project:{createdAt:1,deliveredAt:1,deliveredTime:1,finalPrice:1,refundAmount:1,
                paymentStatus:1,paymentMethod:1,status:1}}
        ]),
        DailyDelivery.find({...deliveryFilter,status:'delivered'})
            .select('subscriptionId dateString slot quantity deliveredAt status').lean()
    ]);
    const ids = [...new Set(deliveries.map(d=>String(d.subscriptionId)))];
    const plans = await Subscription.find(dates.createdAt ? {$or:[dates,{_id:{$in:ids}}]} : {})
        .select('planType price duration quantity createdAt amountReceived paymentStatus').lean();
    const totals = require('./dashboardSales')(orders, deliveries, plans, query.startDate, range);
    const delivered = field => ({...match,status:{$in:['delivered','Delivered']},
        ...(dates.createdAt ? {$or:[{[field]:range},{[field]:null,...dates}]} : {})});
    const [result] = await Order.aggregate([
        ...combined({$and:[delivered('deliveredTime'), mealScope]},Legacy,delivered('deliveredAt')),
        {$set:{
            code:{$toUpper:{$trim:{input:{$ifNull:['$promoCode','']}}}},
            saving:{$ifNull:['$discount',0]},
            tokens:{$ifNull:['$tokenDiscount',{$min:[{$ifNull:['$discount',0]},{$divide:[{$ifNull:['$tokensUsed',0]},10]}]}]},
            net:{$subtract:[{$ifNull:['$finalPrice',0]},{$ifNull:['$refundAmount',0]}]}, fee:{$ifNull:['$deliveryCharge',0]}
        }},
        {$set:{
            coupon:{$cond:[{$ne:['$code','']},{$ifNull:['$couponDiscount',{$max:[0,{$subtract:['$saving','$tokens']}]}]},0]},
            missing:{$cond:[{$and:[{$eq:[{$ifNull:['$discount',null]},null]},{$eq:[{$ifNull:['$couponDiscount',null]},null]}]},1,0]}
        }},
        {$facet:{
            summary:[{$group:{_id:null,orders:{$sum:1},net:{$sum:'$net'},delivery:{$sum:'$fee'},
                discounts:{$sum:'$saving'},tokens:{$sum:'$tokens'},coupons:{$sum:'$coupon'},
                paid:{$sum:{$cond:[{$in:['$paymentStatus',['paid','received']]},'$net',0]}}}}],
            codes:[{$match:{code:{$ne:''}}},{$group:{_id:'$code',uses:{$sum:1},discount:{$sum:'$coupon'},
                missing:{$sum:'$missing'},sales:{$sum:'$net'}}},{$sort:{uses:-1,_id:1}}],
            riders:[{$match:{paymentMethod:'cash_on_delivery'}},
                {$group:{_id:'$assignedTo',orders:{$sum:1},expected:{$sum:{$ifNull:['$finalPrice',0]}},
                    received:{$sum:{$ifNull:['$cashHandover.amount',0]}}}},
                {$lookup:{from:'deliveryboys',localField:'_id',foreignField:'_id',as:'rider'}},
                {$project:{orders:1,expected:1,received:1,name:{$arrayElemAt:['$rider.name',0]}}},
                {$sort:{expected:-1}}]
        }}
    ]).allowDiskUse(true);
    return {...result,totals,summary:result.summary[0] || {}};
}
module.exports = {bill,report,combined,mealScope,dateFilter};
