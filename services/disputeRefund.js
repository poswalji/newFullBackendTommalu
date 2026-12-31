'use strict';
const mongoose = require('mongoose');
const axios = require('axios');
const Order = require('../models/orderSchema');
const Payment = require('../models/payment');
const Dispute = require('../models/dispute');
const Checkout = require('../models/mealCheckout');
const AppError = require('../utils/appError');

const open = ['open', 'under_review', 'escalated'];
const conflict = message => { throw new AppError(message, 409); };
const same = (a,b) => !!a && !!b && String(a) === String(b);

function paise(value) {
  if (!['string','number'].includes(typeof value) || !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value))) {
    throw new AppError('Enter a valid amount with at most two decimal places.',400);
  }
  const [whole, fraction = ''] = String(value).split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2,'0'));
}

function gateway() {
  const { RAZORPAY_KEY_ID: username, RAZORPAY_KEY_SECRET: password } = process.env;
  if (!username || !password) throw new AppError('Razorpay is unavailable. Check payment settings.',503);
  return axios.create({baseURL:'https://api.razorpay.com/v1/', auth:{username,password},
    timeout:7000, maxRedirects:0});
}

async function validatePayment(ticket, body, session) {
  const order = await Order.findById(ticket.orderId).select('+refundLock').session(session).lean();
  if (!order || !same(order.userId,ticket.userId) || !same(order.storeId,ticket.storeId))
    conflict('Order does not match this dispute.');
  if (order.refundLock || order.refundAmount || ['refunded','failed'].includes(order.paymentStatus))
    conflict('This order has a refund, a pending request or an invalid payment.');
  const total = paise(order.finalPrice);
  const amount = paise(body.amount);
  const full = body.action === 'refund_full';
  if (amount < 1 || (full ? amount !== total : amount >= total))
    throw new AppError(full ? 'Full refund must match the amount paid.' : 'Partial refund must be positive and less than the amount paid.',400);

  const records = await Payment.find({orderId:order._id}).limit(2).session(session).lean();
  const payment = records[0];
  if (records.length > 1 || (order.paymentId && !same(order.paymentId,payment?._id)) ||
      (payment && (!same(payment.userId,ticket.userId) || !same(payment.storeId,ticket.storeId) ||
        payment.paymentMethod !== order.paymentMethod || paise(payment.amount) !== total ||
        payment.status !== 'completed' || payment.refundAmount ||
        ![undefined,'none','failed'].includes(payment.refundStatus))))
    conflict('Payment mismatch or previous refund. Check the payment record.');

  const channel = order.paymentMethod === 'online' ? 'razorpay' : 'manual';
  if (body.refundMode !== channel) throw new AppError('Confirm the refund method and amount first.',400);
  if (channel === 'manual') {
    if (!['cash_on_delivery','whatsapp_upi'].includes(order.paymentMethod) ||
        !['delivered','Delivered'].includes(order.status) || body.returned !== true)
      conflict('Only record money already returned for a delivered cash or manual UPI order.');
  } else {
    // Bind the charge to the server-verified checkout, never to a client-supplied payment id.
    if (order.paymentStatus !== 'paid' || !payment || payment.paymentGateway !== 'razorpay' ||
        !same(order.paymentId,payment._id) || !/^pay_[A-Za-z0-9]+$/.test(payment.transactionId) ||
        !payment.gatewayOrderId || !await Checkout.exists({orderId:order._id, owner:String(order.userId),
          gatewayId:payment.gatewayOrderId, capturedId:payment.transactionId, amount:total}).session(session))
      conflict('No verified Razorpay checkout for this order. Check the original payment.');
  }
  return {order, payment, total, amount, channel};
}

async function checkCharge(payment,total) {
  const client = gateway();
  let charge;
  try {
    charge = (await client.get('payments/' + payment.transactionId)).data;
  } catch {
    throw new AppError('Could not verify the Razorpay payment. No refund was requested.',502);
  }
  if (charge?.id !== payment.transactionId || charge.order_id !== payment.gatewayOrderId ||
      charge.status !== 'captured' || charge.currency !== 'INR' || charge.amount !== total ||
      charge.amount_refunded !== 0 || charge.refund_status)
    conflict('Payment is not captured, already refunded or does not match the order.');
}

// No external requests inside a transaction. MongoDB may retry the callback.
async function reserve(id, body, actor) {
  const ticket = await Dispute.findById(id).lean();
  if (!ticket) throw new AppError('Dispute not found',404);
  if (!open.includes(ticket.status) || ticket.refund?.state === 'pending' || ticket.resolution?.action)
    conflict('Already resolved or awaiting refund confirmation. Refresh the ticket.');
  const verified = await validatePayment(ticket,body,null);
  if (verified.channel === 'razorpay') await checkCharge(verified.payment,verified.total);
  const key = 'tm_' + new mongoose.Types.ObjectId().toString();
  return mongoose.connection.transaction(async session => {
    const fresh = await Dispute.findById(id).session(session).lean();
    if (!fresh || !same(ticket.orderId,fresh.orderId) || !open.includes(fresh.status) ||
        fresh.refund?.state === 'pending' || fresh.resolution?.action) conflict('Ticket has changed. Refresh before retrying.');
    const {order,payment,total,amount,channel} = await validatePayment(fresh,body,session);
    if (total !== verified.total || payment?.transactionId !== verified.payment?.transactionId ||
        payment?.gatewayOrderId !== verified.payment?.gatewayOrderId) conflict('Payment changed. Refresh the ticket.');
    const request = {key, startedAt:new Date(), actor, notes:body.notes.trim(), prior:fresh.status, action:body.action,
      amount, total, channel, gatewayPayment:payment?.transactionId, paymentId:payment?._id,
      payoutStatus:payment?.payoutStatus};
    if (channel === 'manual') return settle(fresh, request, payment, 'completed', null, session);
    await Order.updateOne({_id:order._id},{$set:{refundLock:key}},{session});
    await Payment.updateOne({_id:payment._id},{$set:{refundStatus:'processing',
      ...(payment.payoutStatus === 'eligible' ? {payoutStatus:'pending'} : {})}},{session});
    await Dispute.updateOne({_id:id},{$set:{status:'under_review',refundRequest:request,
      refund:{state:'pending',amount:amount/100,channel}},
      $push:{timeline:{action:'Refund requested',performedBy:actor,notes:'₹'+amount/100}}},{session});
    return request;
  });
}

async function settle(ticket, request, payment, state, reference, session) {
  const {amount,total,actor,notes,action,channel} = request;
  const success = state === 'completed';
  const full = amount === total;
  const value = amount / 100;
  const orderUpdate = {$unset:{refundLock:1}};
  if (success) orderUpdate.$set = {refundAmount:value,...(full ? {paymentStatus:'refunded'} : {})};
  await Order.updateOne({_id:ticket.orderId},orderUpdate,{session});
  if (payment) {
    const patch = {refundStatus:state, payoutStatus:request.payoutStatus};
    if (success) {
      Object.assign(patch, {refundAmount:value, refundReason:notes.slice(0,500),
        refundType:full ? 'full' : 'partial', refundTransactionId:reference || undefined});
      if (full) patch.status = 'refunded';
      if (['eligible','pending'].includes(request.payoutStatus)) {
        const net = total - amount;
        const fee = Math.round(net * (payment.commissionRate ?? 10) / 100);
        patch.commissionAmount = fee / 100;
        patch.storePayoutAmount = (net - fee) / 100;
        if (full) patch.payoutStatus = 'cancelled';
      }
    }
    await Payment.updateOne({_id:payment._id},{$set:patch},{session,runValidators:true});
  }
  const refund = {state,channel,amount:value,reference};
  const resolution = {action,amount:value,notes,resolvedAt:new Date(),resolvedBy:actor};
  await Dispute.updateOne({_id:ticket._id},{
    $set:{status:success ? 'resolved' : request.prior, refund, ...(success ? {resolution} : {})},
    $unset:{refundRequest:1},
    $push:{timeline:{action:success ? (channel === 'manual' ? 'Manual refund recorded' : 'Refund processed') : 'Refund failed',
      performedBy:actor,notes:('₹'+value+' · '+notes).slice(0,500)}}
  },{session,runValidators:true});
  return refund;
}

async function sync(id, request, reference, resume = false) {
  const {amount,key,gatewayPayment} = request;
  const path = 'payments/' + gatewayPayment;
  const pending = {state:'pending',amount:amount/100,channel:'razorpay',reference};
  let result;
  try {
    const client = gateway();
    // Reconcile a lost response before resending. Never replay an old request
    // or compete with a refund from outside the dashboard.
    if (resume && !reference) {
      const list = (await client.get(path+'/refunds',{params:{count:100}})).data;
      result = list?.items?.find(row => row.receipt === key);
      if (!result && (list?.count !== 0 || list?.items?.length !== 0 ||
          !(Date.now() - new Date(request.startedAt).getTime() < 24*3600000))) return pending;
    }
    // A lost response must use exactly the same body and idempotency key.
    if (!result) result = reference ? (await client.get(path+'/refunds/'+reference)).data :
      (await client.post(path+'/refund',{amount,speed:'normal',receipt:key},
        {headers:{'X-Refund-Idempotency':key}})).data;
  } catch (error) {
    // An ambiguous error is never proof of failure. Look up the receipt before allowing another attempt.
    if (reference) return pending;
    try {
      const list = (await gateway().get(path+'/refunds',{params:{count:100}})).data;
      result = list?.items?.find(row => row.receipt === key);
      if (!resume && !result && error.response?.status === 400 && error.response?.data?.error?.code === 'BAD_REQUEST_ERROR' &&
          !/duplicate|already|idempoten|receipt/i.test(error.response.data.error.description || '') &&
          list?.count === 0 && list?.items?.length === 0) {
        return finish(id,request,'failed',null);
      }
    } catch { return pending; }
  }
  if (!result || result.payment_id !== gatewayPayment || result.amount !== amount || result.currency !== 'INR' ||
      !/^rfnd_[a-zA-Z0-9]+$/.test(result.id) || (reference && result.id !== reference) ||
      (result.receipt && result.receipt !== key)) return pending;
  if (!['processed','failed'].includes(result.status)) {
    await Dispute.updateOne({_id:id,'refundRequest.key':key},{$set:{'refund.reference':result.id}});
    return {...pending,reference:result.id};
  }
  return finish(id,request,result.status === 'processed' ? 'completed' : 'failed',result.id);
}

function finish(id,request,state,reference) {
  return mongoose.connection.transaction(async session => {
    const ticket = await Dispute.findById(id).select('+refundRequest').session(session).lean();
    if (ticket?.refundRequest?.key !== request.key) return ticket?.refund;
    const order = await Order.findOne({_id:ticket.orderId,refundLock:request.key}).session(session).lean();
    const payment = await Payment.findById(request.paymentId).session(session).lean();
    if (!order || !payment || payment.transactionId !== request.gatewayPayment ||
        payment.refundStatus !== 'processing') conflict('Payment changed. Check the Razorpay refund before retrying.');
    return settle(ticket, request, payment, state, reference, session);
  });
}

async function run(id,body,actor) {
  if (body.action === 'refund_status') {
    const ticket = await Dispute.findById(id).select('+refundRequest').lean();
    if (!ticket?.refundRequest || ticket.refund?.state !== 'pending') conflict('No pending refund. Refresh the ticket.');
    return sync(id,ticket.refundRequest,ticket.refund.reference,true);
  }
  const request = await reserve(id,body,actor);
  return request.channel === 'manual' ? request : sync(id,request);
}

module.exports = {run,paise};
