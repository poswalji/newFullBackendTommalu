const Subscription = require('../models/subscriptionSchema');
const SubscriptionRequest = require('../models/subscriptionRequestSchema');
const SubscriptionPriceLog = require('../models/subscriptionPriceLogSchema');
const DailyDelivery = require('../models/dailyDeliverySchema');
const SubscriptionPlan = require('../models/subscriptionPlanSchema');
const Referral = require('../models/referralSchema');
const ReferralCampaign = require('../models/referralCampaignSchema');
const RewardLedger = require('../models/rewardLedgerSchema');
const User = require('../models/user');
const mongoose = require('mongoose');
const catchAsync = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const notificationService = require('../services/notificationService');

// ==========================================
// 1. Subscription Requests (Public/User)
// ==========================================

const { submit, ledger } = require('./subscriptionCheckout');
const { today, day, DAY, period } = require('../services/subscriptionDates');
exports.createSubscriptionRequest = catchAsync(submit);

// Shift scheduled renewal dates when an approved day off extends an earlier term.
async function savePeriod(subscription, transaction) {
    const persist = async session => {
        if (!subscription.startDate || !subscription.endDate || day(subscription.startDate)>day(subscription.endDate))
            throw new AppError('Invalid subscription dates',400);
        if (subscription.renewedFrom && subscription.isModified('startDate')) {
            const prior = await Subscription.findById(subscription.renewedFrom).session(session);
            if (prior && day(subscription.startDate)<=day(prior.endDate))
                throw new AppError('Renewal cannot overlap the previous plan',409);
        }
        const conflict=subscription.pauseRequests.find(r=>r.status!=='rejected' &&
            (day(r.date)<day(subscription.startDate) || day(r.date)>day(subscription.endDate)));
        if (conflict) throw new AppError('Include the day off on '+iso(conflict.date)+' in the date range.',409);
        await subscription.save({ session });
        const outside=[{dateString:{$lt:iso(subscription.startDate)}},{dateString:{$gt:iso(subscription.endDate)}}];
        if (subscription.planType!=='both') outside.push({slot:{$ne:subscription.planType}});
        await DailyDelivery.updateMany({subscriptionId:subscription._id,dateString:{$gte:iso(today())},
            status:{$in:waiting},$or:outside},{$set:skipStop},{session});
        let parent = subscription;
        while (parent.renewedBy) {
            const child = await Subscription.findById(parent.renewedBy).session(session);
            if (!child || !['active','pending','paused'].includes(child.status) ||
                day(child.startDate) > day(parent.endDate)) break;
            const offset = day(parent.endDate) + DAY - day(child.startDate);
            child.startDate = new Date(+child.startDate + offset);
            child.endDate = new Date(+child.endDate + offset);
            if (child.pauseRequests.some(r=>r.status!=='rejected' && day(r.date)<day(child.startDate)))
                throw new AppError('A renewal day off conflicts with the revised start. Review the renewal first.',409);
            await DailyDelivery.updateMany({subscriptionId:child._id,
                dateString:{$gte:iso(today()),$lt:iso(child.startDate)},status:{$in:waiting}},
                {$set:skipStop},{session});
            await child.save({ session });
            parent = child;
        }
    };
    return transaction ? persist(transaction) : mongoose.connection.transaction(persist);
}

const iso = date => new Date(date).toISOString().slice(0,10);
const waiting = ['assigned','scheduled','pending','accepted'];
const skipStop = {status:'skipped',skippedBySchedule:true,assignedTo:null,deliveryBoyId:null,assignedAt:null};
function calendar(value) {
    if (typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}(T00:00:00(?:\.000)?Z)?$/.test(value) ||
        !Number.isFinite(Date.parse(value)) || iso(value)!==value.slice(0,10))
        throw new AppError('Enter a valid calendar date',400);
    return day(value);
}

// Read, validate and decide under one transaction, including retries on concurrent writes.
async function changeLeave(req, action) {
    const {id,requestId}=req.params;
    if (!mongoose.isObjectIdOrHexString(id)) throw new AppError('Invalid subscription',400);
    return mongoose.connection.transaction(async session=>{
        const creating=action==='request' || action==='admin';
        const filter={_id:id};
        if (action==='request') filter.userId=req.user._id;
        const plan=await Subscription.findOne(filter).session(session);
        if (!plan) throw new AppError('Subscription not found',404);
        const request=!creating && plan.pauseRequests.id(requestId);
        if (!creating && !request) throw new AppError('Pause request not found',404);
        if (request && request.status!=='pending') throw new AppError('Request already processed',409);
        const reason=String(req.body?.reason || '').trim();
        if (action==='reject') {
            request.status='rejected';
            if (reason) request.reason=reason;
            await plan.save({session});
            return plan;
        }
        const when=creating ? calendar(req.body.date) : day(request.date);
        const earliest=today() + (action==='request' ? DAY : 0);
        if (plan.status!=='active' || when<earliest || when<day(plan.startDate) || when>day(plan.endDate))
            throw new AppError('Choose a date within the active plan' + (action==='request'?' from tomorrow onwards':''),400);
        const others=plan.pauseRequests.filter(r=>r!==request && r.status!=='rejected');
        if (others.some(r=>day(r.date)===when)) throw new AppError('Day off already requested for this date',409);
        const reserved=action==='request' ? others.filter(r=>r.status==='pending' && day(r.date)>=today()).length : 0;
        if (action!=='admin' && plan.pausedDaysUsed+reserved>=2)
            throw new AppError('Both available days off are already used or pending',400);
        if (creating) plan.pauseRequests.push({date:new Date(when),reason:reason || (action==='admin'?'Admin Manual Pause':''),
            status:action==='admin'?'approved':'pending'});
        if (action==='request') {
            await plan.save({session});
            return plan;
        }
        const stops={subscriptionId:plan._id,dateString:iso(when)};
        if (await DailyDelivery.exists({...stops,status:{$in:['picked_up','out_for_delivery','delivered']}}).session(session) ||
            plan.deliveryLogs.some(log=>log.status==='delivered' && day(+log.date+19800000)===when))
            throw new AppError('Delivery already started or completed for this day',409);
        await DailyDelivery.updateMany({...stops,status:{$in:waiting}},{$set:skipStop},{session});
        if (request) request.status='approved';
        plan.pausedDaysUsed++;
        plan.endDate=new Date(+plan.endDate+DAY);
        await savePeriod(plan,session);
        return plan;
    });
}

exports.getMySubscriptionRequests = catchAsync(async (req, res, next) => {
    const requests = await Subscription.find({ userId: req.user._id, status: 'pending' }).sort({ createdAt: -1 });
    res.status(200).json({ success: true, count: requests.length, data: requests });
});

// ==========================================
// 2. Admin: Manage Requests
// ==========================================

exports.getAllSubscriptionRequests = catchAsync(async (req, res, next) => {
    const { status = 'pending', page = 1, limit = 20 } = req.query;
    const query = { status };

    const requests = await Subscription.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit * 1);

    const total = await Subscription.countDocuments(query);

    res.status(200).json({
        success: true,
        data: requests,
        pagination: { total, page: Number(page), pages: Math.ceil(total / limit) }
    });
});

exports.approveSubscriptionRequest = catchAsync(async (req, res, next) => {
    const { id } = req.params;
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        const subscription = await Subscription.findById(id).session(session);

        if (!subscription) throw new AppError('Subscription not found', 404);
        if (subscription.status !== 'pending') throw new AppError('Subscription already processed', 400);

        const prior = subscription.renewedFrom && await Subscription.findById(subscription.renewedFrom).session(session);
        Object.assign(subscription, period(subscription.duration, prior?.endDate, Math.max(today(),day(subscription.startDate))));
        subscription.status = 'active';
        await subscription.save({ session });

        // Check for pending referrals
        const pendingReferral = await Referral.findOne({ 
            subscriptionId: subscription._id, 
            status: 'pending' 
        }).session(session);

        if (pendingReferral) {
            // Qualify the referral and reward the referrer
            pendingReferral.status = 'rewarded';
            await pendingReferral.save({ session });

            const referrer = await User.findById(pendingReferral.referrerId).session(session);
            if (referrer) {
                const tokensToCredit = pendingReferral.referrerRewardAmount * 10;
                referrer.tokens += tokensToCredit;
                await referrer.save({ session });

                await RewardLedger.create([{
                    userId: referrer._id,
                    amount: tokensToCredit,
                    transactionType: 'earned',
                    description: `Referral reward for ${subscription.customerName}'s subscription`,
                    referenceModel: 'Referral',
                    referenceId: pendingReferral._id,
                    balanceAfter: referrer.tokens
                }], { session });

                // Notification for Referrer
                notificationService.createNotification({
                    userId: referrer._id,
                    title: 'Referral Reward Earned!',
                    message: `You earned ₹${pendingReferral.referrerRewardAmount} because ${subscription.customerName} started a subscription!`,
                    type: 'general',
                    relatedId: pendingReferral._id,
                    relatedModel: 'Referral'
                });
            }
        }

        await session.commitTransaction();
        session.endSession();

        if (day(subscription.startDate)===today()) {
            try { await require('../services/tiffinDeliveryService').generateDailyTiffinDeliveries(); }
            catch (err) { console.error('Delivery refresh failed',err.message); }
        }
        // Notification for Subscriber
        notificationService.createNotification({
            userId: subscription.userId,
            title: 'Subscription Approved',
            message: 'Subscription approved. First service date ' + subscription.startDate.toISOString().slice(0,10),
            type: 'general',
            relatedId: subscription._id,
            relatedModel: 'Subscription'
        });

        res.status(200).json({
            success: true,
            message: 'Subscription approved and activated',
            data: subscription
        });
    } catch (error) {
        await session.abortTransaction();
        session.endSession();
        return next(error);
    }
});

exports.rejectSubscriptionRequest = catchAsync(async (req, res, next) => {
    const { id } = req.params;
    const { reason } = req.body;
    
    const session = await mongoose.startSession();
    session.startTransaction();
    
    let subscription;
    try {
        subscription = await Subscription.findOne({ _id:id, status:'pending' }).session(session);
        if (!subscription) throw new AppError('Request already processed',409);
        subscription.status = 'rejected';
        subscription.adminNotes = reason;
        if (subscription.razorpayPaymentId) subscription.paymentStatus = 'refund_required';
        if (subscription.tokensUsed) await ledger(subscription.userId, subscription._id, subscription.tokensUsed, session);
        if (subscription.renewedFrom) await require('../models/mealCheckout').updateOne(
            { orderId:subscription._id }, { $unset:{renewalFor:1} }, {session});
        if (subscription.renewedFrom) await Subscription.updateOne(
            { _id: subscription.renewedFrom, renewedBy: subscription._id },
            { $unset:{ renewedBy:1 } },{ session });
        await subscription.save({ session });

        // Reject pending referral
        const pendingReferral = await Referral.findOne({ 
            subscriptionId: subscription._id, 
            status: 'pending' 
        }).session(session);

        if (pendingReferral) {
            pendingReferral.status = 'reversed';
            pendingReferral.notes = 'Subscription request rejected';
            await pendingReferral.save({ session });
        }

        await session.commitTransaction();
        session.endSession();
    } catch (error) {
        await session.abortTransaction();
        session.endSession();
        return next(error);
    }

    // Notification
    notificationService.createNotification({
        userId: subscription.userId,
        title: 'Subscription Rejected',
        message: `Your subscription request was rejected: ${reason}`,
        type: 'general'
    });

    res.status(200).json({ success: true, message: 'Request rejected', data: subscription });
});

// ==========================================
// 3. Admin: Manage Active Subscriptions
// ==========================================

exports.getAllActiveSubscriptions = catchAsync(async (req, res, next) => {
    const { status, page = 1, limit = 20 } = req.query;
    
    // Lazy expire: update status to 'expired' if endDate has passed
    const currentDate = new Date();
    // Setting time to start of day for accurate comparison if needed, or just use exact time
    await Subscription.updateMany({
        status: 'active',
        endDate: { $lt: new Date(today()) }
    }, {
        $set: { status: 'expired' }
    });

    // Default to showing active, paused, expired. Exclude 'pending' as they are in requests.
    const query = {};
    if (status && status !== 'all') {
        query.status = status;
    } else {
        query.status = { $in: ['active', 'paused', 'expired', 'completed', 'cancelled'] };
    }

    const subscriptions = await Subscription.find(query)
        .sort({ createdAt: -1, _id:-1 })
        .skip((page - 1) * limit)
        .limit(limit * 1);

    const total = await Subscription.countDocuments(query);

    res.status(200).json({
        success: true,
        data: subscriptions,
        pagination: { total, page: Number(page), pages: Math.ceil(total / limit) }
    });
});

// Dates are inclusive calendar days. Approved leave extends the calendar span, not the paid duration.
function applyDates(subscription, startDate, endDate) {
    const start=startDate===undefined ? day(subscription.startDate) : calendar(startDate);
    const end=endDate===undefined ? day(subscription.endDate) : calendar(endDate);
    if (!Number.isFinite(start)||!Number.isFinite(end)||end<start)
        throw new AppError('End date must be on or after the start date.',400);
    const duration=1+(end-start)/DAY-(subscription.pausedDaysUsed||0);
    if (duration<1) throw new AppError('Include at least one service day in addition to approved days off.',400);
    subscription.startDate=new Date(start);
    subscription.endDate=new Date(end+DAY-1);
    subscription.duration=duration;
}
async function syncToday() {
    try {
        await require('../services/tiffinDeliveryService').generateDailyTiffinDeliveries();
        return '';
    } catch (e) {
        console.error('Subscription delivery sync failed',e.message);
        return 'Dates saved. Refresh Delivery to sync today’s stops.';
    }
}

exports.updateSubscriptionPeriod = catchAsync(async (req,res)=>{
    const {startDate,endDate}=req.body;
    if (startDate===undefined && endDate===undefined) throw new AppError('Choose a start or end date',400);
    const subscription=await mongoose.connection.transaction(async session=>{
        const plan=await Subscription.findById(req.params.id).session(session);
        if (!plan) throw new AppError('Subscription not found',404);
        applyDates(plan,startDate,endDate);
        await savePeriod(plan,session);
        return plan;
    });
    const deliveryWarning=await syncToday();
    if (subscription.userId) {
        try {
            await notificationService.createNotification({
                userId:subscription.userId,title:'Subscription Validity Updated',
                message:'Your subscription is valid from '+iso(subscription.startDate)+' to '+iso(subscription.endDate)+'.',
                type:'general',relatedId:subscription._id,relatedModel:'Subscription'
            });
        } catch (e) { console.error('Subscription notification failed',e.message); }
    }
    res.status(200).json({success:true,message:'Subscription period updated',data:subscription,deliveryWarning});
});

// Update Price
exports.updateSubscriptionPrice = catchAsync(async (req, res, next) => {
    const { id } = req.params;
    const { newPrice } = req.body;

    if (!newPrice) return next(new AppError('New price is required', 400));

    const subscription = await Subscription.findById(id);
    if (!subscription) return next(new AppError('Subscription not found', 404));

    const oldPrice = subscription.price;
    subscription.price = newPrice;
    await subscription.save();

    // Log the change
    try {
        await SubscriptionPriceLog.create({
            subscriptionId: subscription._id,
            oldPrice,
            newPrice,
            updatedBy: req.user._id,
            reason: 'Admin manual update'
        });
    } catch (logErr) {
        console.error("Failed to create price log:", logErr);
        // Ensure we don't crash the request if logging fails
    }

    // 🔔 Notification
    notificationService.createNotification({
        userId: subscription.userId,
        title: 'Subscription Price Updated',
        message: 'Your subscription price has been updated. Please check details.',
        type: 'general',
        relatedId: subscription._id,
        relatedModel: 'Subscription'
    });

    res.status(200).json({
        success: true,
        message: 'Price updated successfully',
        data: subscription
    });
});

async function changeStatus(subscription,status,adminNotes,session) {
        if (!['active','paused','cancelled','completed','expired'].includes(status) ||
            ['pending','cancelled','rejected'].includes(subscription.status))
            throw new AppError('Refresh the plan before changing its status',409);
        if (status==='active' && day(subscription.endDate)<today())
            throw new AppError('Extend the expired plan before resuming it',409);
        if (status==='cancelled' && subscription.renewedFrom) {
            await Subscription.updateOne({_id:subscription.renewedFrom,renewedBy:subscription._id},
                {$unset:{renewedBy:1}},{session});
            await require('../models/mealCheckout').updateOne({orderId:subscription._id},{$unset:{renewalFor:1}},{session});
        }
        if (status!=='active') await DailyDelivery.updateMany({subscriptionId:subscription._id,
            dateString:{$gte:iso(today())},status:{$in:waiting}},{$set:skipStop},{session});
        subscription.status = status;
        if (adminNotes) subscription.adminNotes = adminNotes;


        // If cancelled, check if we need to reverse a referral reward
        if (status === 'cancelled') {
            const rewardedReferral = await Referral.findOne({ 
                subscriptionId: subscription._id, 
                status: 'rewarded' 
            }).session(session);

            if (rewardedReferral) {
                // Determine if we should reverse based on time (e.g. cancelled within 14 days)
                // For safety, let's reverse it regardless since subscription was cancelled
                rewardedReferral.status = 'reversed';
                rewardedReferral.notes = 'Subscription cancelled. Reward reversed.';
                await rewardedReferral.save({ session });

                const referrer = await User.findById(rewardedReferral.referrerId).session(session);
                if (referrer) {
                    const tokensToReverse = rewardedReferral.referrerRewardAmount * 10;
                    referrer.tokens = Math.max(0, referrer.tokens - tokensToReverse);
                    await referrer.save({ session });

                    await RewardLedger.create([{
                        userId: referrer._id,
                        amount: -tokensToReverse,
                        transactionType: 'reversed',
                        description: `Referral reward reversed due to cancelled subscription`,
                        referenceModel: 'Referral',
                        referenceId: rewardedReferral._id,
                        balanceAfter: referrer.tokens
                    }], { session });
                }
            }
        }

}

// Toggle Status (Pause/Resume/Cancel)
exports.updateSubscriptionStatus = catchAsync(async (req, res, next) => {
    const { id } = req.params;
    const { status, adminNotes } = req.body;
    const pending = await Subscription.exists({ _id:id, status:'pending' });
    if (pending && status === 'active') return exports.approveSubscriptionRequest(req,res,next);
    if (pending && ['cancelled','rejected'].includes(status)) return exports.rejectSubscriptionRequest(req,res,next);

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        const subscription = await Subscription.findById(id).session(session);
        if (!subscription) throw new AppError('Subscription not found', 404);

        await changeStatus(subscription,status,adminNotes,session);
        await subscription.save({session});

        await session.commitTransaction();
        session.endSession();

        // Trigger delivery refresh so delivery schedule updates if paused or resumed
        try {
            const { generateDailyTiffinDeliveries } = require('../services/tiffinDeliveryService');
            await generateDailyTiffinDeliveries();
        } catch (e) {
            console.error('Error syncing deliveries on status update:', e.message);
        }

        res.status(200).json({
            success: true,
            message: 'Subscription status updated',
            data: subscription
        });
    } catch (error) {
        await session.abortTransaction();
        session.endSession();
        return next(error);
    }
});

// Full Edit: Update Subscription Details
exports.updateSubscriptionDetails = catchAsync(async (req, res, next) => {
    const { id } = req.params;
    const {
        customerName,
        mobileNumber,
        deliveryAddress,
        planType,
        planName,
        price,
        duration,
        startDate,
        endDate,
        quantity,
        rotiPreference,
        status,
        adminNotes
    } = req.body;

    const subscription = await Subscription.findById(id);
    if (!subscription) return next(new AppError('Subscription not found', 404));

    if (customerName) subscription.customerName = customerName.trim();
    if (mobileNumber) subscription.mobileNumber = mobileNumber.trim();
    if (deliveryAddress) {
        // A date edit must preserve routing and optional GPS values, including absent coordinates.
        for (const key of ['street','city','pincode','landmark','area']) {
            const value=deliveryAddress[key];
            if (value==null) continue;
            const text=String(value).trim();
            if (text || key==='landmark' || key==='area') subscription.set('deliveryAddress.'+key,text);
        }
        const coords=deliveryAddress.coordinates;
        if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
            subscription.set('deliveryAddress.coordinates.lat',coords.lat);
            subscription.set('deliveryAddress.coordinates.lng',coords.lng);
        }
    }
    if (quantity!==undefined && (!Number.isSafeInteger(Number(quantity)) || Number(quantity)<1))
        throw new AppError('Invalid quantity',400);
    if (duration!==undefined && (!Number.isSafeInteger(Number(duration)) || Number(duration)<1))
        throw new AppError('Invalid duration',400);
    if (planType && ['lunch', 'dinner', 'both'].includes(planType)) {
        subscription.planType = planType;
    }
    if (planName) subscription.planName = planName.trim();
    if (price !== undefined && !isNaN(Number(price))) {
        subscription.price = Number(price);
    }
    if (startDate!==undefined || endDate!==undefined) {
        applyDates(subscription,startDate,endDate);
    } else if (duration!==undefined) {
        applyDates(subscription,undefined,iso(day(subscription.startDate)+(Number(duration)+(subscription.pausedDaysUsed||0)-1)*DAY));
    }
    if (quantity !== undefined && !isNaN(Number(quantity))) {
        subscription.quantity = Math.max(1, Number(quantity));
    }
    if (rotiPreference) {
        subscription.rotiPreference = rotiPreference.trim();
    }

    if (adminNotes !== undefined) {
        subscription.adminNotes = adminNotes.trim();
    }
    if (req.body.deliverySequence !== undefined && !isNaN(Number(req.body.deliverySequence))) {
        subscription.deliverySequence = Math.max(0, Number(req.body.deliverySequence));
    }

    await mongoose.connection.transaction(async session=>{
        if (status && status!==subscription.status)
            await changeStatus(subscription,status,adminNotes,session);
        await savePeriod(subscription,session);
        const details={};
        for (const field of ['customerName','mobileNumber','deliveryAddress','deliverySequence','quantity','rotiPreference','planName'])
            if (req.body[field]!==undefined) details[field]=subscription[field];
        if (Object.keys(details).length) await DailyDelivery.updateMany({
            subscriptionId:subscription._id,dateString:{$gte:iso(today())},status:{$in:waiting}
        },{$set:details},{session});
    });

    const deliveryWarning=await syncToday();
    res.status(200).json({
        success: true,deliveryWarning,
        message: 'Subscription details updated successfully',
        data: subscription
    });
});

// Admin Add Pause
exports.adminAddPause = catchAsync(async (req, res, next) => {
    const subscription = await changeLeave(req, 'admin');
    res.status(200).json({
        success: true,
        message: 'Pause added successfully and plan extended by 1 day',
        data: subscription
    });
});

// ==========================================
// 4. User: View Own
// ==========================================

exports.getUserSubscriptions = catchAsync(async (req, res, next) => {
    const dateString=iso(today());
    const plans=await Subscription.find({userId:req.user._id}).select('-adminNotes -razorpayPaymentId -razorpayOrderId -deliveryLogs')
        .sort({createdAt:-1}).lean();
    const stops=await DailyDelivery.find({subscriptionId:{$in:plans.map(p=>p._id)},dateString})
        .select('subscriptionId slot status deliveredAt').lean();
    for (const plan of plans) {
        if (plan.status==='active' && iso(plan.endDate)<dateString) plan.status='expired';
        plan.todayDeliveries=stops.filter(stop=>String(stop.subscriptionId)===String(plan._id))
            .map(({slot,status,deliveredAt})=>({slot,status,deliveredAt,dateString}));
    }
    res.status(200).json({success:true,count:plans.length,data:plans});
});

// ==========================================
// 5. Pause Functionality
// ==========================================

exports.requestPause = catchAsync(async (req, res, next) => {
    const subscription = await changeLeave(req, 'request');
    res.status(200).json({
        success: true,
        message: 'Pause request submitted successfully',
        data: subscription
    });
});

exports.approvePauseRequest = catchAsync(async (req, res, next) => {
    const subscription = await changeLeave(req, 'approve');
    const request = subscription.pauseRequests.id(req.params.requestId);
    // Notification
    notificationService.createNotification({
        userId: subscription.userId,
        title: 'Pause Request Approved',
        message: `Your request to pause subscription on ${new Date(request.date).toDateString()} has been approved. Your plan is extended by 1 day.`,
        type: 'general',
        relatedId: subscription._id,
        relatedModel: 'Subscription'
    });

    res.status(200).json({
        success: true,
        message: 'Pause request approved and plan extended',
        data: subscription
    });
});

exports.rejectPauseRequest = catchAsync(async (req, res, next) => {
    const subscription = await changeLeave(req, 'reject');
    const request = subscription.pauseRequests.id(req.params.requestId);
    // Notification
    notificationService.createNotification({
        userId: subscription.userId,
        title: 'Pause Request Rejected',
        message: `Your request to pause subscription on ${new Date(request.date).toDateString()} was rejected.`,
        type: 'general'
    });

    res.status(200).json({
        success: true,
        message: 'Pause request rejected',
        data: subscription
    });
});

// ==========================================
// 6. Admin: Create Manual / WhatsApp Subscription
// ==========================================
const { phoneNumber } = require('../services/manualOrders');
const { createHash } = require('node:crypto');
const digest = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const activePlan = p => p.isActive && (!p.endDate || day(p.endDate)>=today());

exports.manualOptions = catchAsync(async (req,res)=>{
    const [plans,areas]=await Promise.all([
        SubscriptionPlan.find({isActive:true}).sort({duration:1}).lean(),
        require('../models/area').find({isActive:true}).select('displayName name').lean()
    ]);
    res.set('Cache-Control','no-store').json({success:true,data:{
        today:iso(today()),plans:plans.filter(activePlan),areas:areas.map(a=>a.displayName||a.name)
    }});
});
function phoneVariants(phone) {
    return [phone,'+91'+phone,'91'+phone,'0'+phone];
}
async function matchCustomer(phone) {
    const matches=await User.find({role:'customer',status:{$ne:'suspended'},phone:{$in:phoneVariants(phone)}})
        .select('name addresses').limit(2).lean();
    return matches.length===1 ? matches[0] : null;
}
exports.manualCustomer = catchAsync(async (req,res)=>{
    const phone=phoneNumber(req.body.mobileNumber);
    const [user,last,order]=await Promise.all([
        matchCustomer(phone),
        Subscription.findOne({mobileNumber:{$in:phoneVariants(phone)}}).sort({createdAt:-1})
            .select('customerName deliveryAddress').lean(),
        require('../models/orderSchema').findOne({customerPhone:phone,status:{$nin:['Cancelled','cancelled','Rejected']}})
            .sort({createdAt:-1}).select('customerName deliveryAddress area').lean()
    ]);
    const saved=user?.addresses?.find(a=>a.isDefault)||user?.addresses?.[0];
    const address=last?.deliveryAddress||order?.deliveryAddress||saved;
    res.set('Cache-Control','no-store').json({success:true,data:{
        name:user?.name||last?.customerName||order?.customerName||'',street:address?.street||'',
        landmark:address?.landmark||'',area:address?.area||(!last && order?.area)||'',
        city:address?.city||'Jaipur',pincode:address?.pincode||''
    }});
});
function manualText(value,max,required=false) {
    const text=typeof value==='string'?value.trim():'';
    if ((required && !text) || text.length>max) throw new AppError('Check name, address and notes',400);
    return text;
}
exports.createManualSubscription = catchAsync(async (req,res)=>{
    const b=req.body;
    const mobileNumber=phoneNumber(b.mobileNumber);
    const customerName=manualText(b.customerName,90,true);
    const a=b.deliveryAddress;
    const deliveryAddress={
        street:manualText(a?.street,300,true),area:manualText(a?.area,80),landmark:manualText(a?.landmark,120),
        city:manualText(a?.city,80)||'Jaipur',pincode:manualText(a?.pincode,6)||'303002'
    };
    if (!/^\d{6}$/.test(deliveryAddress.pincode)) throw new AppError('Check delivery PIN',400);
    const {planType,duration,quantity,price,requestId,channel,paymentMethod,amountReceived}=b;
    if (typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(requestId))
        throw new AppError('Refresh the page and reopen Add subscription',400);
    if (!['lunch','dinner','both'].includes(planType)||!['call','whatsapp','offline'].includes(channel))
        throw new AppError('Choose a meal and source',400);
    if (!Number.isInteger(duration)||duration<1||duration>365||!Number.isInteger(quantity)||quantity<1||quantity>100)
        throw new AppError('Check duration and quantity',400);
    if (![price,amountReceived].every(n=>Number.isFinite(n)&&n>=0&&n<=1000000&&Math.abs(n*100-Math.round(n*100))<0.000001)
        ||price<1||amountReceived>price||!['whatsapp_upi','cash','bank_transfer','pending'].includes(paymentMethod)
        ||(paymentMethod==='pending')!==(amountReceived===0)) throw new AppError('Check total and payment received',400);
    const paymentStatus=amountReceived===0?'pending':amountReceived===price?'paid':'partial';
    const start=calendar(b.startDate);
    const {startDate,endDate}=period(duration,null,start);
    const deliverySequence=b.deliverySequence??0;
    if (!Number.isInteger(deliverySequence)||deliverySequence<0||deliverySequence>9999)
        throw new AppError('Check delivery stop number',400);
    const user=await matchCustomer(mobileNumber);
    const fingerprint=digest(b);
    const locks=Subscription.db.collection('manual_subscription_guards');
    let saved,replayed;
    try {
        await Subscription.db.transaction(async session=>{
            // Serialize all slots for one mobile. Both overlaps lunch and dinner.
            await locks.updateOne({_id:digest(mobileNumber)},{$inc:{attempts:1}},{upsert:true,session});
            const old=await Subscription.findOne({manualRequest:requestId}).select('+manualFingerprint').session(session);
            if (old) {
                if(old.manualFingerprint!==fingerprint) throw new AppError('Request changed. Check Subscribers.',409);
                saved=old;replayed=true;return;
            }
            if (start<today()) throw new AppError('Choose today or a future date',400);
            const overlap=await Subscription.findOne({
                mobileNumber:{$in:phoneVariants(mobileNumber)},status:{$in:['pending','active','paused']},
                planType:{$in:planType==='both'?['both','lunch','dinner']:['both',planType]},
                startDate:{$lte:endDate},endDate:{$gte:startDate}
            }).sort({endDate:-1}).session(session);
            if (overlap) throw new AppError('Existing '+overlap.planType+' plan covers '+iso(overlap.startDate)+' to '+iso(overlap.endDate)+'. Check Subscribers or choose a later date.',409);
            let plan;
            if (b.planId) {
                if (!mongoose.isObjectIdOrHexString(b.planId)) throw new AppError('Select a valid plan',400);
                plan=await SubscriptionPlan.findById(b.planId).session(session);
                if (!plan||!activePlan(plan)||plan.planType!==planType||plan.duration!==duration||
                    (b.agreedPrice!==true && Math.round(plan.price*quantity*100)!==Math.round(price*100)))
                    throw new AppError('Plan changed. Reopen Add subscription.',409);
            } else {
                if (b.agreedPrice!==true||price<quantity) throw new AppError('Enter a custom plan total',400);
                const spec={title:'Custom '+planType+' · '+duration+' days',planType,duration,isActive:false,price:price/quantity};
                plan=await SubscriptionPlan.findOneAndUpdate(spec,{$setOnInsert:spec},{upsert:true,new:true,session});
            }
            [saved]=await Subscription.create([{
                userId:user && user.name.trim().toLowerCase()===customerName.toLowerCase()?user._id:null,
                customerName,mobileNumber,deliveryAddress,planId:plan._id,planName:plan.title,
                planType,duration,startDate,endDate,quantity,price,paymentMethod,paymentStatus,amountReceived,
                status:'active',deliverySequence,rotiPreference:manualText(b.rotiPreference,80)||'Standard',
                adminNotes:manualText(b.adminNotes,400),manualChannel:channel,manualRequest:requestId,manualFingerprint:fingerprint
            }],{session});
            replayed=false;
        });
    } catch(err) {
        if (err.code===11000) throw new AppError('Another save is in progress. Check Subscribers.',409);
        throw err;
    }
    let deliveryWarning='';
    if (day(saved.startDate)===today() && saved.status==='active') {
        try {
            const {generateDailyTiffinDeliveries}=require('../services/tiffinDeliveryService');
            const dateString=iso(today());
            await generateDailyTiffinDeliveries(dateString);
            const stops=await DailyDelivery.find({subscriptionId:saved._id,dateString}).select('assignedTo').lean();
            if(stops.length!==(saved.planType==='both'?2:1)) deliveryWarning='Check today’s tiffin list.';
            else if(stops.some(s=>!s.assignedTo)) deliveryWarning='Assign a rider in Delivery.';
        } catch {
            deliveryWarning='Delivery sync pending. Refresh Delivery before dispatch.';
        }
    }
    res.status(replayed?200:201).json({success:true,replayed,deliveryWarning,
        data:{_id:saved._id,customerName:saved.customerName,startDate:saved.startDate,endDate:saved.endDate,status:saved.status}});
});
