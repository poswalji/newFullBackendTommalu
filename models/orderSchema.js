const mongoose = require("mongoose");
const User = require("./user"); // import User model
const Store = require("./store"); // import Store model

// const OrderSchema = new mongoose.Schema({
//   userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
//   storeId: { type: mongoose.Schema.Types.ObjectId, ref: "Store", required: true },
//   orderTime: { type: Date, default: Date.now },
//   deliveredTime: { type: Date },

//   // 📌 Snapshot of delivery address
//   deliveryAddress: {
//     label: { type: String, enum: ["Home", "Work", "Other"], default: "Home" },
//     street: { type: String, required: true },
//     city: { type: String, required: true },
//     state: { type: String },
//     pincode: { type: String, required: true },
//     country: { type: String, default: "India" }
//   },

//   items: [
//     {
//       menuId: { type: mongoose.Schema.Types.ObjectId, ref: "Menu", required: true },
//       itemName: { type: String, required: true },
//       quantity: { type: Number, default: 1 },
//       itemPrice: { type: Number, required: true }
//     }
//   ],

//   discount: { type: Number, default: 0 },
//   promoCode: { type: String },
//   finalPrice: { type: Number, required: true },

//   status: {
//     type: String,
//     enum: ["Pending", "Confirmed", "OutForDelivery", "Delivered", "Cancelled"],
//     default: "Pending"
//   }
// },
// { timestamps: true });


// // Ensure virtuals appear in JSON and objects



// OrderSchema.set("toObject", { virtuals: true });
// OrderSchema.set("toJSON", { virtuals: true });  

// module.exports = mongoose.model("Order", OrderSchema);

const OrderSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: false },
  customerName: { type: String, trim: true },
  customerPhone: { type: String, trim: true },
  orderNumber: { type: String, trim: true },
  notes: { type: String, trim: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: "Store", required: false },
  orderTime: { type: Date, default: Date.now },
  deliveredTime: { type: Date },
  reviewPromptDismissedAt: { type: Date, select: false },

  deliveryAddress: {
    label: { type: String, enum: ["Home", "Work", "Other"], default: "Home" },
    street: { type: String, required: true },
    city: { type: String, required: true },
    state: { type: String },
    pincode: { type: String, required: true },
    country: { type: String, default: "India" },
    locationLink: { type: String }
  },

  items: [
    {
      menuItemId: { type: mongoose.Schema.Types.ObjectId, ref: "MenuItem" },
      itemName: { type: String, required: true },
      quantity: { type: Number, default: 1 },
      itemPrice: { type: Number, required: true }
    }
  ],

  discount: { type: Number, default: 0 },
  promoCode: { type: String },
  deliveryCharge: { type: Number, default: 0 },
  couponDiscount: Number,
  tokenDiscount: Number,
  cashHandover: { type: mongoose.Schema.Types.Mixed },
  tokensUsed: { type: Number, default: 0 },
  finalPrice: { type: Number, required: true },

  status: {
    type: String,
    enum: [
      "Pending", "Confirmed", "OutForDelivery", "Delivered", "Cancelled", "Rejected",
      "pending", "confirmed", "out_for_delivery", "delivered", "cancelled",
      "preparing", "ready", "refund_initiated", "refund_completed",
      "payment_pending", "payment_received", "payment_failed",
      "assigned", "accepted", "picked_up", "failed"
    ],
    default: "Pending"
  },
  rejectionReason: {
    type: String,
    maxlength: [500, "Rejection reason too long"]
  },

  // ✅ Cancellation reason bhi add karein
  cancellationReason: {
    type: String,
    maxlength: [500, "Cancellation reason too long"]
  },

  refundLock: {type:String,select:false},
  refundAmount: {type:Number,min:0},
  // ✅ Payment tracking
  paymentMethod: {
    type: String,
    enum: ['cash_on_delivery', 'online', 'wallet', 'whatsapp_upi'],
    default: 'cash_on_delivery'
  },
  paymentStatus: {
    type: String,
    enum: ['pending', 'paid', 'failed', 'refunded'],
    default: 'pending'
  },
  paymentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Payment',
    sparse: true
  },

  // ✅ Delivery tracking
  deliveryPartner: {
    type: String,
    enum: ['self', 'platform', 'external', null],
    default: null
  },
  estimatedDeliveryTime: {
    type: Date
  },
  trackingId: {
    type: String,
    sparse: true
  },

  // Checkout writes these tasks in the same transaction as the order.
  // Existing orders have no tasks and must never be mailed retroactively.
  receiptMail: {
    type: new mongoose.Schema({
      due: Date, attempts: Number, admin: Boolean, customer: Boolean
    }, { _id: false }),
    select: false
  },

  // ✅ Metadata for fraud detection, analytics, etc.
  metadata: {
    type: mongoose.Schema.Types.Mixed
  },
  
  // ✅ Delivery Boy fields
  assignedTo: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'DeliveryBoy',
    default: null
  },
  assignedAt: {
    type: Date
  },
  pickedUpAt: {
    type: Date
  },
  failureReason: {
    type: String
  },
  timeSlot: {
    type: String,
    enum: ['lunch', 'dinner', 'any', null],
    default: null
  },
  // ✅ Area-based delivery (Dynamic cluster)
  area: {
    type: String,
    default: 'Area Not Assigned',
    trim: true
  },
  // ✅ Source tracking for WhatsApp orders
  source: {
    type: String,
    enum: ['website', 'whatsapp_manual'],
    default: 'website'
  },
  // ✅ Subscription flag
  isSubscription: {
    type: Boolean,
    default: false
  },
  // ✅ Delivery Route Stop Sequence (Admin assigned sequence)
  deliverySequence: {
    type: Number,
    default: 0
  }
}, { timestamps: true });

// ✅ Index for fast delivery boy assignment queries
OrderSchema.index({ 'metadata.isHomemade': 1, createdAt: -1, _id: -1 });
OrderSchema.index({ 'receiptMail.due': 1 }, { sparse: true });
OrderSchema.index({ source: 1, createdAt: -1 });
OrderSchema.index({ createdAt:-1 });
OrderSchema.index({userId:1,createdAt:-1,_id:-1});
OrderSchema.index({userId:1,deliveredTime:-1,_id:-1});
OrderSchema.index({ area: 1, assignedTo: 1 });
OrderSchema.index({ assignedTo: 1, createdAt: -1 });

// Pre-save hook to calculate finalPrice if not set
OrderSchema.pre('save', function (next) {
  // If finalPrice is not set, calculate it from items, discount, and delivery charge
  if (this.isModified('items') || this.isModified('discount') || this.isModified('deliveryCharge') || this.isNew) {
    let subtotal = 0;
    this.items.forEach(item => {
      subtotal += item.itemPrice * item.quantity;
    });
    // Include delivery charge in final price calculation
    const deliveryCharge = this.deliveryCharge || 0;
    this.finalPrice = Math.max(0, Math.round((subtotal + deliveryCharge - (this.discount || 0)) * 100) / 100);
  }
  next();
});

module.exports = mongoose.model("Order", OrderSchema);
