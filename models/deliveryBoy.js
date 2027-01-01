const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const DeliveryBoySchema = new mongoose.Schema({
  joiningDate: { type: String, select: false },
  monthlySalary: { type: Number, min: 0, select: false },
  shift: { type: String, enum: ['Lunch','Dinner','Both'], select: false },
  employmentStatus: { type: String, enum: ['Active','On leave','Inactive','Left'], select: false },
  name: {
    type: String,
    required: [true, 'Please provide a name'],
    trim: true,
  },
  phone: {
    type: String,
    required: [true, 'Please provide a phone number'],
    unique: true,
  },
  password: {
    type: String,
    required: [true, 'Please provide a password'],
    minlength: 6,
    select: false, // Don't return password by default
  },
  isActive: {
    type: Boolean,
    default: true,
  }
}, { timestamps: true });

// Hash password before saving
DeliveryBoySchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 12);
  next();
});

// Compare password
DeliveryBoySchema.methods.correctPassword = async function (candidatePassword, userPassword) {
  return await bcrypt.compare(candidatePassword, userPassword);
};

module.exports = mongoose.model('DeliveryBoy', DeliveryBoySchema);
