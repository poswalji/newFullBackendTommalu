const mongoose = require('mongoose');

const subscriptionSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: false
    },
    customerName: {
        type: String,
        required: [true, 'Customer name is required']
    },
    mobileNumber: {
        type: String,
        required: [true, 'Mobile number is required']
    },
    deliveryAddress: {
        street: { type: String, required: true },
        landmark: String,
        area: String,
        city: { type: String, required: true },
        pincode: { type: String, required: true },
        coordinates: {
            lat: Number,
            lng: Number
        }
    },
    planId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SubscriptionPlan',
        required: true
    },
    renewedFrom: { type: mongoose.Schema.Types.ObjectId, ref: 'Subscription', index: true },
    renewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Subscription' },
    manualRequest: { type:String, select:false },
    manualFingerprint: { type:String, select:false },
    manualChannel: String,
    amountReceived: Number,
    paymentMethod: String,
    paymentStatus: String,
    razorpayOrderId: String,
    razorpayPaymentId: String,
    tokensUsed: { type: Number, default: 0 },
    planName: String, // Snapshot of plan title
    price: Number,    // Snapshot of plan price
    planType: {
        type: String,
        enum: ['lunch', 'dinner', 'both'],
        required: true
    },
    duration: {
        type: Number,
        default: 30, 
        required: true
    },
    status: {
        type: String,
        enum: ['pending', 'active', 'paused', 'completed', 'cancelled', 'rejected', 'expired'],
        default: 'pending'
    },
    startDate: {
        type: Date,
        required: true
    },
    endDate: {
        type: Date,
        required: true
    },
    quantity: {
        type: Number,
        default: 1,
        min: 1
    },
    rotiPreference: {
        type: String,
        default: 'Standard'
    },
    routeSequence: {
        lunch: { type: Number, min: 0 },
        dinner: { type: Number, min: 0 }
    },
    deliverySequence: {
        type: Number,
        default: 0
    },
    // Referral System
    appliedReferralCode: {
        type: String,
        uppercase: true,
        trim: true
    },
    referralDiscount: {
        type: Number,
        default: 0
    },
    adminNotes: String,

    // Logs for daily deliveries
    deliveryLogs: [{
        date: Date,
        status: {
            type: String,
            enum: ['scheduled', 'delivered', 'skipped', 'paused', 'cancelled'],
            default: 'scheduled'
        },
        deliverySlot: String, // 'lunch' or 'dinner'
        notes: String
    }],

    // Pause functionality tracking
    pausedDaysUsed: {
        type: Number,
        default: 0
    },
    pauseRequests: [{
        date: { type: Date, required: true },
        status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
        requestDate: { type: Date, default: Date.now },
        reason: String
    }]
}, {
    timestamps: true
});

module.exports = mongoose.model('Subscription', subscriptionSchema);
