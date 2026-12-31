const {priceMeal} = require('./mealPricing');
const AppError = require('../utils/appError');
const {createHash} = require('node:crypto');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function check(ok, message, code=400) {
    if (!ok) throw new AppError(message,code);
}
function phoneNumber(value) {
    const phone = typeof value === 'string' ? value.replace(/[ ()-]/g,'').replace(/^(?:\+?91|0)(?=[6-9]\d{9}$)/,'') : '';
    check(/^[6-9]\d{9}$/.test(phone),'Enter a valid Indian mobile number');
    return phone;
}
function options(menu,slot) {
    const types = menu.dayOfWeek==='Sunday' ? [slot==='lunch'?'sundayLunch':'sundayDinner'] :
        ['regular','desiSpecial','paneerSpecial'];
    const refs = {dailyItem:{}};
    return types.flatMap(thaliType=>{
        try {
            const [item] = priceMeal(menu,refs,{slot:slot==='lunch'?'Lunch':'Dinner',quantity:1,thaliType},new Date()).items;
            return [{thaliType,itemName:item.itemName,itemPrice:item.itemPrice}];
        } catch { return []; }
    });
}
function money(n,max=100000) {
    check(Number.isFinite(n) && n>=0 && n<=max && Math.abs(n*100-Math.round(n*100))<0.000001,'Check the amount');
    return Math.round(n*100);
}
function clean(v,max,required=true) {
    const s=typeof v==='string'?v.trim():'';
    check((s || !required) && s.length<=max,'Check customer, item and address details');
    return s;
}
function prepare(body,menu,refs) {
    const phone=phoneNumber(body.customerPhone);
    const slot=body.mealType;
    check(['lunch','dinner'].includes(slot),'Select lunch or dinner');
    check(['call','whatsapp'].includes(body.channel),'Select WhatsApp or call');
    check(typeof body.requestId==='string' && /^[a-zA-Z0-9_-]{16,80}$/.test(body.requestId),'Please reopen Add Order');
    check(body.date===menu.date,'Date changed. Reopen Add Order.',409);
    const paymentMethod=body.paymentMethod;
    check(['cash_on_delivery','whatsapp_upi'].includes(paymentMethod),'Choose COD or UPI paid');
    const paymentStatus=paymentMethod==='whatsapp_upi'?'paid':'pending';
    check(!body.paymentStatus || body.paymentStatus===paymentStatus,'Check payment status');
    const choices=options(menu,slot);
    check(Array.isArray(body.items) && body.items.length && body.items.length<=15,'Select at least one item');
    let plates=0;
    const items=body.items.map(line=>{
        check(line && Number.isInteger(line.quantity) && line.quantity>0 && line.quantity<=100,'Invalid quantity');
        const custom=line.thaliType==='custom';
        const choice=choices.find(c=>c.thaliType===line.thaliType);
        check(custom || (choice && choice.itemPrice===line.itemPrice),'Menu updated. Reopen Add Order.',409);
        const price=money(line.itemPrice,10000);
        check(price>0,'Item price must be positive');
        const key={regular:'regularItem',desiSpecial:'desiItem',paneerSpecial:'paneerItem'}[line.thaliType];
        if (!custom) plates+=line.quantity;
        return {menuItemId:(refs[key]||refs.dailyItem)._id,itemName:custom?clean(line.itemName,80):choice.itemName,
            quantity:line.quantity,itemPrice:price/100};
    });
    const fee=money(body.deliveryCharge??0,1000), discount=money(body.discount??0);
    const total=items.reduce((n,i)=>n+Math.round(i.itemPrice*100)*i.quantity,fee)-discount;
    check(total>0 && total===body.expectedPaise,'Review total and discount');
    const a=body.deliveryAddress;
    const address={street:clean(a?.street,300),city:clean(a?.city,60,false)||'Jaipur',state:'Rajasthan',
        pincode:clean(a?.pincode,6,false)||'303002',label:'Home',country:'India'};
    check(/^\d{6}$/.test(address.pincode),'Enter a six-digit PIN');
    const name=clean(body.customerName,80), notes=clean(body.notes,300,false);
    const summary=items.map(i=>i.quantity+' × '+i.itemName).join(', ');
    return {customerPhone:phone,customerName:name,storeId:refs.store._id,deliveryAddress:address,
        area:clean(a.area,80,false),notes,items,discount:discount/100,deliveryCharge:fee/100,
        finalPrice:total/100,paymentMethod,paymentStatus,timeSlot:slot,status:'Confirmed',source:'whatsapp_manual',
        metadata:{manualOrder:true,isHomemade:true,orderSource:body.channel,mealType:slot,dailyMenuDate:menu.date,
            orderedItems:summary,thaliName:summary,plates:plates||items.reduce((n,i)=>n+i.quantity,0),
            customerPhone:phone,customerName:name,adminNotes:notes,specialInstructions:notes,paymentMethod,paymentStatus,
            manualRequest:body.requestId,manualFingerprint:hash(body)}};
}

// Serialize manual writes for one phone, day and shift across serverless instances.
// Mongo's _id index is available even when automatic index creation is disabled.
async function saveOnce(Order, draft, range) {
    const m=draft.metadata;
    const locks=Order.db.collection('manual_order_slots');
    const _id=hash([m.dailyMenuDate,draft.customerPhone,draft.timeSlot]);
    const session=await Order.db.startSession();
    try {
        let result;
        await session.withTransaction(async()=>{
            await locks.updateOne({_id},{$inc:{attempts:1}},{session,upsert:true});
            const old=await Order.findOne({createdAt:range,'metadata.manualRequest':m.manualRequest}).session(session);
            if (old) {
                check(old.metadata.manualFingerprint===m.manualFingerprint,'Request changed. Check existing orders.',409);
                result={order:old,replayed:true};
                return;
            }
            const previous=await Order.findOne({createdAt:range,
                status:{$nin:['Cancelled','cancelled','Rejected','rejected','payment_failed','failed']},
                $and:[{$or:[{customerPhone:draft.customerPhone},{'metadata.customerPhone':draft.customerPhone}]},
                    {$or:[{timeSlot:draft.timeSlot},{'metadata.mealType':new RegExp('^'+draft.timeSlot+'$','i')}]}]
            }).session(session);
            if (previous) throw new AppError('Already ordered for '+draft.timeSlot+' today. Check #'+
                (previous.orderNumber || String(previous._id).slice(-6).toUpperCase())+' before adding another.',409);
            const order=new Order(draft);
            order.orderNumber=(m.orderSource==='call'?'CL-':'WA-')+String(order._id).slice(-8).toUpperCase();
            await order.save({session});
            result={order,replayed:false};
        });
        return result;
    } catch (err) {
        if (err.code===11000) throw new AppError('Order already being saved. Refresh Orders before retrying.',409);
        throw err;
    } finally { await session.endSession(); }
}
module.exports={phoneNumber,options,prepare,saveOnce};
