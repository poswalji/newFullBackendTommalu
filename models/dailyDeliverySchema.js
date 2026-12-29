const mongoose = require('mongoose');

const dailyDeliverySchema = new mongoose.Schema({
    subscriptionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Subscription',
        required: true
    },
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
    customerName: {
        type: String,
        trim: true
    },
    mobileNumber: {
        type: String,
        trim: true
    },
    date: {
        type: Date,
        required: true
    },
    dateString: {
        type: String,
        required: true,
        trim: true // e.g. "2026-11-01"
    },
    slot: {
        type: String,
        enum: ['lunch', 'dinner'],
        required: true
    },
    status: {
        type: String,
        enum: [
            'scheduled',
            'pending',
            'assigned',
            'accepted',
            'picked_up',
            'out_for_delivery',
            'delivered',
            'failed',
            'cancelled',
            'skipped'
        ],
        default: 'scheduled'
    },
    menuItems: [{
        name: String,
        quantity: Number
    }],
    quantity: {
        type: Number,
        default: 1
    },
    rotiPreference: {
        type: String,
        default: 'Standard'
    },
    planName: {
        type: String,
        trim: true
    },
    deliveryAddress: {
        street: String,
        landmark: String,
        city: String,
        pincode: String,
        coordinates: {
            lat: Number,
            lng: Number
        }
    },
    area: {
        type: String,
        default: 'Area Not Assigned',
        trim: true
    },
    deliverySequence: {
        type: Number,
        default: 0
    },
    deliveryBoyId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'DeliveryBoy',
        default: null
    },
    assignedTo: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'DeliveryBoy',
        default: null
    },
    skippedBySchedule: Boolean,
    assignedAt: {
        type: Date
    },
    pickedUpAt: {
        type: Date
    },
    deliveredAt: {
        type: Date
    },
    failureReason: {
        type: String,
        trim: true
    },
    notes: {
        type: String,
        trim: true
    }
}, {
    timestamps: true
});

// Pre-save hook to keep deliveryBoyId and assignedTo in sync
dailyDeliverySchema.pre('save', function (next) {
    if (this.assignedTo && !this.deliveryBoyId) {
        this.deliveryBoyId = this.assignedTo;
    } else if (this.deliveryBoyId && !this.assignedTo) {
        this.assignedTo = this.deliveryBoyId;
    }
    next();
});

// Compound index to guarantee one delivery per slot per subscription per day (idempotency)
dailyDeliverySchema.index({ subscriptionId: 1, dateString: 1, slot: 1 }, { unique: true });
dailyDeliverySchema.index({ dateString: 1, slot: 1, area: 1, assignedTo: 1 });
dailyDeliverySchema.index({ assignedTo: 1, dateString: 1, status: 1 });
dailyDeliverySchema.index({ area: 1, dateString: 1 });

module.exports = mongoose.model('DailyDelivery', dailyDeliverySchema);
