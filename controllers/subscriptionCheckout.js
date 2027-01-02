const mongoose = require('mongoose');
const Subscription = require('../models/subscriptionSchema');
const Plan = require('../models/subscriptionPlanSchema');
const Checkout = require('../models/mealCheckout');
const User = require('../models/user');
const Ledger = require('../models/rewardLedgerSchema');
const Campaign = require('../models/referralCampaignSchema');
const Referral = require('../models/referralSchema');
const { capturedPayment } = require('../services/mealPricing');
const { getRazorpayClient } = require('./razorpayController');
const { period, day, today } = require('../services/subscriptionDates');
const AppError = require('../utils/appError');

async function ledger(userId, subscriptionId, amount, session) {
    const query = { _id: userId };
    if (amount < 0) query.tokens = { $gte: -amount };
    const user = await User.findOneAndUpdate(query, { $inc: { tokens: amount } }, { new: true, session });
    if (!user) throw new AppError('Token balance changed. Please check your balance.', 409);
    await Ledger.create([{ userId, amount, balanceAfter: user.tokens, referenceId: subscriptionId,
        referenceModel: 'Subscription', transactionType: amount < 0 ? 'redeemed' : 'reversed',
        description: amount < 0 ? 'Subscription discount' : 'Subscription request rejected' }], { session });
}

async function buildDraft(body, user, online) {
    const { planId, renewedFrom, customerName, mobileNumber, deliveryAddress, referralCode, redeemTokens } = body;
    if (!mongoose.isObjectIdOrHexString(planId) || (renewedFrom && !mongoose.isObjectIdOrHexString(renewedFrom)))
        throw new AppError('Choose a valid plan',400);
    if (typeof mobileNumber!=='string' || !/^\d{10}$/.test(mobileNumber.trim()) ||
        !String(customerName || '').trim() || !String(deliveryAddress?.street || '').trim() ||
        !String(deliveryAddress?.city || '').trim() || !deliveryAddress?.pincode)
        throw new AppError('Enter your name, 10-digit phone and complete delivery address',400);
    const plan = await Plan.findById(planId);
    if (!plan?.isActive || (plan.endDate && day(plan.endDate) < today()) || !(plan.price > 0))
        throw new AppError('Choose an available plan', 409);
    const previous = renewedFrom && await Subscription.findOne({ _id: renewedFrom, userId: user._id,
        status: { $in: ['active','expired','completed'] }, renewedBy: null, planType: plan.planType });
    if (renewedFrom && !previous) throw new AppError('This plan cannot be renewed again. Refresh My Subscriptions.', 409);
    const quantity = previous?.quantity || 1;
    const duration = plan.duration || 30;
    const dates = period(duration, previous?.endDate, Math.max(today(),day(plan.startDate || today())));
    let price = plan.price * quantity;
    let referral;
    if (referralCode) {
        const campaign = await Campaign.findOne({ isActive: true });
        const referrer = await User.findOne({ referralCode: String(referralCode).toUpperCase() });
        if (!campaign || !referrer || referrer._id.equals(user._id) || redeemTokens ||
            await Subscription.exists({ userId: user._id }) || await Referral.exists({ referredUserId: user._id }))
            throw new AppError('Referral is only available on an eligible first subscription', 400);
        referral = { referrerId: referrer._id, referredUserId: user._id, referralCodeUsed: referrer.referralCode,
            campaignId: campaign._id, referrerRewardAmount: campaign.referrerReward,
            refereeDiscountAmount: Math.min(price, campaign.newSubscriberDiscount), status: 'pending' };
        price -= referral.refereeDiscountAmount;
    }
    const tokensUsed = redeemTokens ? Math.min(Math.max(0,user.tokens || 0), Math.floor(price * 10)) : 0;
    const amount = Math.round(price * 100) - tokensUsed * 10;
    if (body.expectedPaise !== amount || body.duration !== duration || body.quantity !== quantity ||
        (online && amount < 100)) throw new AppError('Plan or balance changed. Reopen your plan to review.', 409);
    const subscription = new Subscription({
        userId: user._id, customerName, mobileNumber, deliveryAddress, planId, planName: plan.title,
        planType: plan.planType, duration, ...dates, renewedFrom: previous?._id, quantity,
        rotiPreference: previous?.rotiPreference || 'Standard', price: amount / 100, tokensUsed,
        appliedReferralCode: referral?.referralCodeUsed, referralDiscount: referral?.refereeDiscountAmount || 0,
        paymentMethod: online ? 'online' : amount ? 'cash_on_delivery' : 'wallet',
        paymentStatus: amount ? 'pending' : 'paid', status: 'pending'
    });
    await subscription.validate();
    return { amount, draft: { data: subscription.toObject(), referral, addressLabel: deliveryAddress.label } };
}

async function submit(req, res) {
    const { idempotencyKey, razorpayOrderId } = req.body;
    if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(idempotencyKey))
        throw new AppError('Reopen checkout to continue', 400);
    const owner = String(req.user._id);
    const key = owner + ':subscription:' + idempotencyKey;
    let checkout = await Checkout.findById(key);
    const completed = id => res.json({ success: true, completed: true, data: { _id: id } });
    if (checkout?.orderId) return completed(checkout.orderId);
    if (req.body.cancelUnpaid && !checkout?.gatewayId) throw new AppError('Checkout not found. Check your payment.',409);
    if (req.body.renewedFrom && !mongoose.isObjectIdOrHexString(req.body.renewedFrom))
        throw new AppError('Invalid renewal',400);
    if (!checkout && req.body.renewedFrom) {
        const open = await Checkout.findOne({ owner, renewalFor:req.body.renewedFrom, orderId:null });
        if (open?.gatewayId) return res.json({ recover:true, order_id:open.gatewayId,
            checkoutKey:open._id.slice((owner + ':subscription:').length) });
    }
    let paid;
    if (checkout?.gatewayId) {
        if (req.prepareSubscription) return res.json({ recover: true, order_id: checkout.gatewayId });
        if (razorpayOrderId !== checkout.gatewayId) throw new AppError('Check your original payment', 409);
        const result = await getRazorpayClient().orders.fetchPayments(checkout.gatewayId);
        if (!Array.isArray(result?.items) || result.items.some(p=>!p?.status) ||
            (result.count!=null && result.count!==result.items.length))
            throw new AppError('Could not verify payment. Check again.',409);
        if (req.body.cancelUnpaid===true) {
            if (checkout.capturedId || result.items.some(p => p.status !== 'failed'))
                throw new AppError('Payment in progress. Check status before retrying.',409);
            const released = await Checkout.updateOne({ _id:key, orderId:null, capturedId:null },
                { $unset:{renewalFor:1},$set:{expiresAt:new Date(Date.now()+30*86400000)} });
            if (!released.matchedCount) throw new AppError('Check your payment status',409);
            return res.json({cancelled:true});
        }
        paid = capturedPayment(result.items, checkout.gatewayId, checkout.amount);
        if (!paid) throw new AppError('Payment not captured yet. Please check again.', 409);
        await Checkout.updateOne({ _id: key }, { $set: { capturedId: paid.id }, $unset: { expiresAt: 1 } });
    } else {
        if (razorpayOrderId || req.body.paymentMethod === 'online')
            throw new AppError('Original checkout not found. Please contact support.', 409);
        const quote = await buildDraft(req.body, req.user, req.prepareSubscription);
        checkout = new Checkout({ _id: key, owner, renewalFor:quote.draft.data.renewedFrom, ...quote });
        if (req.prepareSubscription) {
            const gateway = await getRazorpayClient().orders.create({ amount: quote.amount, currency: 'INR',
                receipt: String(quote.draft.data._id) });
            checkout.gatewayId = gateway.id;
            checkout.expiresAt = new Date(Date.now() + 30 * 86400000);
            try { await checkout.save(); }
            catch (err) {
                if (err.code === 11000) {
                    const winner=await Checkout.findOne({owner,$or:[{_id:key},
                        ...(checkout.renewalFor?[{renewalFor:checkout.renewalFor}]:[])]});
                    if (winner?.orderId) return completed(winner.orderId);
                    if (winner?.gatewayId) return res.json({recover:true,order_id:winner.gatewayId,
                        checkoutKey:winner._id.slice((owner+':subscription:').length)});
                    throw new AppError('Check the original renewal payment',409);
                }
                throw err;
            }
            return res.json({ success: true, order_id: gateway.id, currency: 'INR', amount: quote.amount });
        }
    }
    const { data, referral } = checkout.draft;
    const session = await mongoose.startSession();
    let subscription;
    try {
        await session.withTransaction(async () => {
            if (data.renewedFrom) {
                const previous = await Subscription.findOneAndUpdate({ _id: data.renewedFrom, userId: data.userId,
                    renewedBy: null }, { $set: { renewedBy: data._id } }, { session });
                if (!previous) throw new AppError('Renewal already submitted. Check My Subscriptions.', 409);
                Object.assign(data, period(data.duration, previous.endDate, Math.max(today(),day(data.startDate))));
            }
            if (paid) Object.assign(data, { paymentStatus: 'paid', razorpayPaymentId: paid.id,
                razorpayOrderId: checkout.gatewayId });
            if (data.tokensUsed) await ledger(data.userId, data._id, -data.tokensUsed, session);
            [subscription] = await Subscription.create([data], { session });
            if (referral) await Referral.create([{ ...referral, subscriptionId: data._id }], { session });
            if (paid) {
                const saved = await Checkout.updateOne({ _id:key, orderId:null },
                    { $set:{ orderId:data._id }, $unset:{ draft:1 } },{ session });
                if (!saved.modifiedCount) throw new AppError('Already submitted',409);
            } else await Checkout.create([{ _id:key, owner, renewalFor:data.renewedFrom, orderId:data._id }],{ session });
        });
    } catch (error) {
        const previous = await Checkout.findById(key);
        if (previous?.orderId) return completed(previous.orderId);
        throw error;
    } finally { await session.endSession(); }
    await require('../services/addressBook').remember(User,data.userId,data.deliveryAddress,
        data.mobileNumber,checkout.draft.addressLabel);
    return res.status(201).json({ success:true, data:subscription });
}
module.exports = { submit, ledger };
