const jwt = require('jsonwebtoken');
const DeliveryBoy = require('../models/deliveryBoy');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');

const staffFields = '+joiningDate +monthlySalary +shift +employmentStatus';
function profile(rider) {
  const { _id, name, phone, isActive, createdAt, joiningDate, monthlySalary, shift, employmentStatus } = rider;
  return { _id, name, phone, isActive, createdAt, joiningDate, monthlySalary, shift,
    employmentStatus: employmentStatus || (isActive ? 'Active' : 'Inactive') };
}

function staffChanges(body) {
  const changes = {};
  const {joiningDate, monthlySalary, shift, employmentStatus, isActive} = body;
  if (joiningDate !== undefined) {
    if (joiningDate !== null && (typeof joiningDate !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(joiningDate) || !Number.isFinite(Date.parse(joiningDate)) ||
        new Date(joiningDate).toISOString().slice(0,10) !== joiningDate))
      throw new AppError('Invalid joining date',400);
    changes.joiningDate = joiningDate;
  }
  if (monthlySalary !== undefined) {
    if (monthlySalary !== null && (typeof monthlySalary !== 'number' ||
        !/^\d{1,10}(\.\d{1,2})?$/.test(String(monthlySalary))))
      throw new AppError('Enter a non-negative monthly salary in rupees',400);
    changes.monthlySalary = monthlySalary;
  }
  if (shift !== undefined) {
    if (![null,'Lunch','Dinner','Both'].includes(shift)) throw new AppError('Invalid shift',400);
    changes.shift = shift;
  }
  if (employmentStatus !== undefined || isActive !== undefined) {
    if (isActive !== undefined && typeof isActive !== 'boolean') throw new AppError('Invalid activation',400);
    const status = employmentStatus === undefined ? (isActive ? 'Active' : 'Inactive') : employmentStatus;
    if (!['Active','Inactive','On leave','Left'].includes(status)) throw new AppError('Invalid status',400);
    changes.employmentStatus = status;
    changes.isActive = status === 'Active';
  }
  return changes;
}

exports.myProfile = asyncHandler(async (req,res,next) => {
  const rider = await DeliveryBoy.findOne({_id:req.deliveryBoy._id,isActive:true}).select(staffFields);
  if (!rider) return next(new AppError('Active rider required',403));
  res.set('Cache-Control','private, no-store').json({success:true,data:profile(rider)});
});

const signToken = (id) => {
  return jwt.sign({ id, role: 'delivery' }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '90d',
  });
};

const createSendToken = (user, statusCode, res) => {
  const token = signToken(user._id);

  // Remove password from output
  user.password = undefined;

  res.status(statusCode).json({
    success: true,
    token,
    data: {
      user
    }
  });
};

// ✅ PUBLIC: Login Delivery Boy
exports.loginDeliveryBoy = asyncHandler(async (req, res, next) => {
  const { phone, password } = req.body;

  if (!phone || !password) {
    return next(new AppError('Please provide phone and password!', 400));
  }

  const deliveryBoy = await DeliveryBoy.findOne({ phone }).select('+password');

  if (!deliveryBoy || !(await deliveryBoy.correctPassword(password, deliveryBoy.password))) {
    return next(new AppError('Incorrect phone or password', 401));
  }

  if (!deliveryBoy.isActive) {
    return next(new AppError('This account is deactivated. Please contact admin.', 401));
  }

  createSendToken(deliveryBoy, 200, res);
});

// ✅ ADMIN: Create Delivery Boy
exports.createDeliveryBoy = asyncHandler(async (req, res, next) => {
  const newDeliveryBoy = await DeliveryBoy.create({
    name: req.body.name,
    phone: req.body.phone,
    password: req.body.password,
    ...staffChanges(req.body)
  });

  newDeliveryBoy.password = undefined;

  res.status(201).json({
    success: true,
    data: profile(newDeliveryBoy)
  });
});

// ✅ ADMIN: Get All Delivery Boys
exports.getAllDeliveryBoys = asyncHandler(async (req, res, next) => {
  const deliveryBoys = await DeliveryBoy.find().select(staffFields);
  res.set('Cache-Control','private, no-store');
  
  res.status(200).json({
    success: true,
    results: deliveryBoys.length,
    data: deliveryBoys.map(profile)
  });
});

// ✅ ADMIN: Update Delivery Boy
exports.updateDeliveryBoy = asyncHandler(async (req, res, next) => {
  const deliveryBoy = await DeliveryBoy.findById(req.params.id).select(staffFields);
  if (!deliveryBoy) return next(new AppError('Rider not found',404));
  Object.assign(deliveryBoy,staffChanges(req.body));
  for (const field of ['name','phone','password']) {
    if (req.body[field] !== undefined && (field!=='password' || req.body[field]))
      deliveryBoy[field]=req.body[field];
  }
  await deliveryBoy.save();
  res.json({success:true,data:profile(deliveryBoy)});
});

// ✅ ADMIN: Deactivate Delivery Boy
exports.deactivateDeliveryBoy = asyncHandler(async (req, res, next) => {
  const deliveryBoy = await DeliveryBoy.findByIdAndUpdate(req.params.id, { isActive: false, employmentStatus:'Inactive' }, {
    new: true,
    runValidators: true
  });

  if (!deliveryBoy) {
    return next(new AppError('No delivery boy found with that ID', 404));
  }

  res.status(200).json({
    success: true,
    message: 'Delivery boy deactivated successfully'
  });
});

